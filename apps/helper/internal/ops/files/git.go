package files

import (
	"bytes"
	"context"
	"errors"
	"os/user"
	"path"
	"strings"

	"panel/helper/internal/execx"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// GitRunner runs git in dir as owner and returns its standard output.
type GitRunner func(ctx context.Context, owner, dir string, args ...string) ([]byte, error)

// ErrNotRepo is what a GitRunner returns when dir isn't in a checkout.
var ErrNotRepo = errors.New("not a git checkout")

const (
	gitBin     = "/usr/bin/git"
	runuserBin = "/usr/sbin/runuser"
	envBin     = "/usr/bin/env"
	// maxChanges listed: a checkout with node_modules uncommitted could
	// report tens of thousands.
	maxChanges = 2000
	// gitNotRepo is git's exit code outside a checkout (and for other
	// fatal errors, which the page treats the same way: no git banner).
	gitNotRepo = 128
)

// SystemGit runs git through runuser as the folder's owner, never root:
// a checkout's config can name programs git runs (core.fsmonitor, a
// pager), and its owner may have written them. As the owner those run with
// no more rights than the owner has. Optional locks are off so asking for
// the status never rewrites the index under a running deploy.
func SystemGit(ctx context.Context, owner, dir string, args ...string) ([]byte, error) {
	u, err := user.Lookup(owner)
	if err != nil {
		return nil, err
	}
	argv := []string{"-u", owner, "--", envBin, "-i", "HOME=" + u.HomeDir, "USER=" + owner, "PATH=/usr/local/bin:/usr/bin:/bin",
		"LANG=C.UTF-8", "GIT_OPTIONAL_LOCKS=0", "GIT_TERMINAL_PROMPT=0",
		gitBin, "-c", "core.fsmonitor=false", "-c", "core.quotepath=false", "-C", dir}
	res, err := execx.Run(ctx, execx.Cmd{Path: runuserBin, Args: append(argv, args...), Dir: "/", MaxOutput: maxWrite + 1})
	if err != nil {
		return nil, err
	}
	if res.ExitCode == gitNotRepo {
		return nil, ErrNotRepo
	}
	if res.ExitCode != 0 {
		return nil, errors.New(strings.TrimSpace(string(res.Stderr)))
	}
	return res.Stdout, nil
}

// gitOwner finds the account git runs as: the folder's owner, never root.
func (s *Service) gitOwner(ctx context.Context, dir string) (string, string) {
	if s.Git == nil {
		return "", "Git isn't available to the panel here."
	}
	info, err := s.Probe.DirInfo(ctx, dir)
	if err != nil || info.Owner == "" {
		return "", "Couldn't tell who owns the folder."
	}
	if info.Owner == "root" {
		return "", "The folder belongs to root, and the panel never runs git as root."
	}
	return info.Owner, ""
}

// GitStatus says whether the folder is a checkout and which files differ
// from the last commit, so the editor can warn before a deploy refuses to
// pull over uncommitted changes.
func (s *Service) GitStatus(ctx context.Context, _ rpc.Caller, p protocol.FilesGitParams) (protocol.FilesGitResult, error) {
	out := protocol.FilesGitResult{Changes: []protocol.FileChange{}}
	root, err := s.open(ctx, p.Dir, "")
	if err != nil {
		return out, err
	}
	_ = root.Close()
	owner, note := s.gitOwner(ctx, p.Dir)
	if owner == "" {
		out.Note = &note
		return out, nil
	}
	prefix, err := s.Git(ctx, owner, p.Dir, "rev-parse", "--show-prefix")
	if errors.Is(err, ErrNotRepo) {
		return out, nil
	}
	if err != nil {
		msg := "Couldn't ask git: " + err.Error()
		out.Note = &msg
		return out, nil
	}
	raw, err := s.Git(ctx, owner, p.Dir, "status", "--porcelain=v1", "-z", "--branch", "--untracked-files=normal", "--", ".")
	if err != nil {
		msg := "Couldn't ask git: " + err.Error()
		out.Note = &msg
		return out, nil
	}
	out.Repo = true
	out.Branch, out.Changes, out.Truncated = ParseStatus(raw, strings.TrimSpace(string(prefix)))
	return out, nil
}

// ParseStatus reads `git status --porcelain=v1 -z --branch`. Paths are the
// repository's; prefix (the folder's place in it, "app/" or "") is cut so
// they match the editor's tree, and changes outside the folder are left out.
func ParseStatus(raw []byte, prefix string) (branch string, changes []protocol.FileChange, truncated bool) {
	changes = []protocol.FileChange{}
	fields := bytes.Split(raw, []byte{0})
	for i := 0; i < len(fields); i++ {
		f := string(fields[i])
		if len(f) < 3 {
			continue
		}
		if strings.HasPrefix(f, "## ") {
			branch = branchName(f[3:])
			continue
		}
		x, y, name := f[0], f[1], f[3:]
		if x == 'R' || x == 'C' {
			i++ // the original name follows a rename or copy
		}
		rel, ok := strings.CutPrefix(name, prefix)
		if !ok || rel == "" {
			continue
		}
		if len(changes) == maxChanges {
			truncated = true
			break
		}
		changes = append(changes, protocol.FileChange{Path: strings.TrimSuffix(rel, "/"), Status: changeStatus(x, y)})
	}
	return branch, changes, truncated
}

// branchName reads "main...origin/main [ahead 1]", "No commits yet on
// main" or "HEAD (no branch)".
func branchName(s string) string {
	if rest, ok := strings.CutPrefix(s, "No commits yet on "); ok {
		return rest
	}
	if strings.HasPrefix(s, "HEAD (no branch)") {
		return ""
	}
	name, _, _ := strings.Cut(s, "...")
	name, _, _ = strings.Cut(name, " ")
	return name
}

func changeStatus(x, y byte) protocol.FileChangeStatus {
	switch {
	case x == '?' && y == '?':
		return protocol.FileChangeStatusUntracked
	case x == 'U' || y == 'U' || (x == 'A' && y == 'A') || (x == 'D' && y == 'D'):
		return protocol.FileChangeStatusConflicted
	case x == 'R' || y == 'R':
		return protocol.FileChangeStatusRenamed
	case x == 'D' || y == 'D':
		return protocol.FileChangeStatusDeleted
	case x == 'A':
		return protocol.FileChangeStatusAdded
	}
	return protocol.FileChangeStatusModified
}

// GitHead returns a file as it was in the last commit, to diff against
// before saving.
func (s *Service) GitHead(ctx context.Context, c rpc.Caller, p protocol.FilesGitHeadParams) (protocol.FilesGitHeadResult, error) {
	out := protocol.FilesGitHeadResult{}
	if IsSecret(p.Path) && s.now().Sub(c.LastAuthAt) > rpc.ReauthWindow {
		return out, rpc.Errorf(protocol.RpcErrorCodeReauthRequired, "%s may hold passwords or keys. Confirm your password to read it.", path.Base(p.Path))
	}
	if err := editablePath(p.Path); err != nil {
		return out, err
	}
	root, err := s.open(ctx, p.Dir, p.Path)
	if err != nil {
		return out, err
	}
	_ = root.Close()
	owner, note := s.gitOwner(ctx, p.Dir)
	if owner == "" {
		return out, rpc.Errorf(protocol.RpcErrorCodeConflict, "%s", note)
	}
	// "HEAD:./x" is x relative to the folder git runs in, not the
	// repository's top; "--" can't be used with show's rev:path form, and
	// the path can't start with "-" after "./".
	raw, err := s.Git(ctx, owner, p.Dir, "show", "HEAD:./"+p.Path)
	if err != nil {
		return out, nil // not committed yet, or no commits: nothing to diff against
	}
	if len(raw) > maxWrite || bytes.IndexByte(raw, 0) >= 0 {
		return out, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "The committed %s is too big or not text, so it can't be compared here.", p.Path)
	}
	out.Exists, out.Content = true, string(raw)
	return out, nil
}
