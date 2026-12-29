//go:build linux

package explorer

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"io"
	"os"
	"path"
	"sort"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"

	"panel/helper/internal/beneath"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// Ls lists one folder the way ls -la does, as the account in use: folders
// first, then names in a case-blind order, a page at a time.
func (s *Service) Ls(_ context.Context, c rpc.Caller, p protocol.FilesLsParams) (protocol.FilesLsResult, error) {
	out := protocol.FilesLsResult{Path: p.Path, Entries: []protocol.FilesLsEntry{}, Offset: p.Offset}
	if err := checkPath(p.Path); err != nil {
		return out, err
	}
	a, err := s.actor(c, p.Mode)
	if err != nil {
		return out, err
	}
	out.As = a.name
	if s.locked(p.Path) {
		return out, fsError(errLocked, p.Path)
	}
	var n names
	err = beneath.As(a.cred, func() error {
		fd, err := beneath.OpenAbs(p.Path, syscall.O_RDONLY|syscall.O_DIRECTORY)
		if err != nil {
			return err
		}
		f := os.NewFile(uintptr(fd), p.Path)
		defer f.Close()
		real, err := beneath.RealPath(fd)
		if err != nil {
			return err
		}
		if s.locked(real) {
			return errLocked
		}
		out.RealPath = real
		out.Note = noteFor(real)
		dirents, err := f.ReadDir(maxNames + 1)
		if err != nil && !errors.Is(err, io.EOF) {
			return beneath.Explain(err)
		}
		if len(dirents) > maxNames {
			dirents, out.Truncated = dirents[:maxNames], true
		}
		sortDirents(dirents)
		out.Total = len(dirents)
		end := min(p.Offset+p.Limit, len(dirents))
		for i := p.Offset; i < end; i++ {
			if e, ok := s.entry(fd, real, dirents[i].Name(), &n); ok {
				out.Entries = append(out.Entries, e)
			}
		}
		return nil
	})
	if errors.Is(err, beneath.ErrDenied) {
		out.Denied = deniedAt(a, p.Path)
		return out, nil
	}
	if err != nil {
		return out, fsError(err, p.Path)
	}
	return out, nil
}

// sortDirents puts folders first, then names case-blind (d_type says which
// is a folder without a stat per name).
func sortDirents(d []os.DirEntry) {
	sort.Slice(d, func(a, b int) bool {
		da, db := d[a].IsDir(), d[b].IsDir()
		if da != db {
			return da
		}
		la, lb := strings.ToLower(d[a].Name()), strings.ToLower(d[b].Name())
		if la != lb {
			return la < lb
		}
		return d[a].Name() < d[b].Name()
	})
}

// entry describes one name of the open folder fd (at real).
func (s *Service) entry(fd int, real, name string, n *names) (protocol.FilesLsEntry, bool) {
	raw, err := beneath.LstatAt(fd, name)
	if err != nil {
		return protocol.FilesLsEntry{}, false // removed while listing
	}
	st := toStat(&raw)
	full := path.Join(real, name)
	e := protocol.FilesLsEntry{
		Name: name, Kind: st.kind(), Type: st.otherType(), Size: int(st.size), Perm: int(st.permission),
		Owner: n.user(st.uid), Group: n.group(st.gid), Modified: st.mtime,
		Locked: s.locked(full), Secret: s.isSecret(full),
	}
	if st.isLink {
		e.Target, _ = beneath.ReadlinkAt(fd, name)
		tfd, tst, err := openPath(full)
		switch {
		case err == nil:
			e.TargetDir = tst.isDir
			_ = syscall.Close(tfd)
		case errors.Is(err, beneath.ErrNotFound), errors.Is(err, beneath.ErrNotFolder):
			e.Broken = true
		}
	}
	return e, true
}

// Stat is the info panel: stat, file, dpkg -S, and what Panel knows.
func (s *Service) Stat(ctx context.Context, c rpc.Caller, p protocol.FilesPathParams) (protocol.FilesStatResult, error) {
	out := protocol.FilesStatResult{Path: p.Path}
	if err := checkPath(p.Path); err != nil {
		return out, err
	}
	a, err := s.actor(c, p.Mode)
	if err != nil {
		return out, err
	}
	if s.locked(p.Path) {
		out.Locked = true
	}
	var head []byte
	var n names
	err = beneath.As(a.cred, func() error {
		st, err := lstatPath(p.Path)
		if err != nil {
			return err
		}
		fill(&out, st, &n)
		out.RealPath = p.Path
		if st.isLink {
			out.Target, _ = readLink(p.Path)
			real, err := realPathOf(p.Path)
			if err != nil {
				out.Broken = true
				return nil
			}
			out.RealPath = real
		} else if p.Path != "/" {
			// The folder above may be reached through a link (/etc/nginx/sites-enabled/x).
			if real, err := realPathOf(p.Path); err == nil {
				out.RealPath = real
			}
		}
		if s.locked(out.RealPath) {
			out.Locked = true
			return nil
		}
		f, _, _, err := openRegular(p.Path)
		if err != nil {
			return nil // a folder, a special file, or not readable as this account
		}
		defer f.Close()
		head, _ = readUpTo(f, headBytes)
		return nil
	})
	if errors.Is(err, beneath.ErrDenied) {
		out.Denied = deniedAt(a, p.Path)
		return out, nil
	}
	if err != nil {
		return out, fsError(err, p.Path)
	}
	real := out.RealPath
	out.Secret = s.isSecret(p.Path) || s.isSecret(real)
	if out.Locked {
		return out, nil
	}
	out.Description = describe(out.Kind, out.Type, path.Base(real), head)
	// A secret's first bytes aren't read for the marker: no password yet.
	if !out.Secret {
		out.PanelID = panelMarker(head)
	}
	if s.Package != nil {
		out.Package = s.Package(ctx, real)
	}
	out.AppFolder = s.appFolderOf(ctx, real)
	out.Sites = s.sitesOf(ctx, real)
	switch {
	case s.panelOwn(real):
		out.Protected = "Panel's own files: change them with panelctl over SSH, never from here"
	default:
		out.Protected = protectedReason(real)
	}
	out.Check = checkName(checkFor(real))
	if c.Role == protocol.RoleAdmin {
		if w, err := s.writer(ctx, c, p.Mode, real); err == nil {
			out.WriteAs = w.name
		}
	}
	return out, nil
}

// headBytes is how much of a file the info panel reads: enough for file's
// magic numbers and a marker comment near the top.
const headBytes = 4096

func fill(out *protocol.FilesStatResult, st fileStat, n *names) {
	out.Kind, out.Type = st.kind(), st.otherType()
	out.Size, out.Perm = int(st.size), int(st.permission)
	out.Uid, out.Gid = int(st.uid), int(st.gid)
	out.Owner, out.Group = n.user(st.uid), n.group(st.gid)
	out.Modified, out.Accessed, out.Changed = st.mtime, st.atime, st.ctime
}

// Cat returns a file to view: text (the first 1 MB), an image to draw, or
// a note that it is binary. Secrets need the password again and each read
// is audited.
func (s *Service) Cat(_ context.Context, c rpc.Caller, p protocol.FilesPathParams) (out protocol.FilesCatResult, err error) {
	out.Path = p.Path
	if err := checkPath(p.Path); err != nil {
		return out, err
	}
	a, err := s.actor(c, p.Mode)
	if err != nil {
		return out, err
	}
	if s.locked(p.Path) {
		return out, fsError(errLocked, p.Path)
	}
	secret := false
	err = beneath.As(a.cred, func() error {
		f, st, real, err := openRegular(p.Path)
		if errors.Is(err, beneath.ErrIsFolder) {
			out.Folder = true
			return nil
		}
		if err != nil {
			return err
		}
		defer f.Close()
		if s.locked(real) {
			return errLocked
		}
		if s.isSecret(p.Path) || s.isSecret(real) {
			secret = true
			if err := s.needsPassword(c, path.Base(p.Path), "read"); err != nil {
				return err
			}
		}
		out.Size = int(st.size)
		data, err := readUpTo(f, maxImage+1)
		if err != nil {
			return err
		}
		fillContent(&out, path.Base(real), data, st.size)
		return nil
	})
	if errors.Is(err, beneath.ErrDenied) {
		out.Denied = deniedAt(a, p.Path)
		return out, nil
	}
	if secret {
		s.record(c, "files.secretRead", p.Path, err)
	}
	if err != nil {
		return protocol.FilesCatResult{Path: p.Path}, fsError(err, p.Path)
	}
	return out, nil
}

// fillContent decides how a file is shown from its first bytes.
func fillContent(out *protocol.FilesCatResult, name string, data []byte, size int64) {
	mime := contentType(name, data)
	out.Mime = mime
	if isImage(mime) && len(data) <= maxImage {
		out.Image = base64.StdEncoding.EncodeToString(data)
		if mime != "image/svg+xml" {
			return
		}
	}
	text := data[:min(len(data), maxRead)]
	out.Truncated = int64(len(text)) < max(size, int64(len(data)))
	if bytes.IndexByte(text[:min(len(text), binarySniff)], 0) >= 0 {
		out.Binary = true
		return
	}
	out.Content = strings.ToValidUTF8(string(text), "\uFFFD")
	if !out.Truncated && utf8.Valid(text) {
		sum := digest(text)
		out.Sha256 = &sum
	}
}

// maxCompletions is how many names Tab offers, as bash asks past 100.
const maxCompletions = 200

// Complete is Tab: the names in a folder that start with what was typed.
// "/etc/ngi" completes in /etc; "/etc/" lists /etc. Dotfiles are offered
// only once a dot is typed, as bash does.
func (s *Service) Complete(_ context.Context, c rpc.Caller, p protocol.FilesPathParams) (protocol.FilesCompleteResult, error) {
	out := protocol.FilesCompleteResult{Matches: []protocol.FilesCompleteResultMatchesElem{}}
	dir, prefix := splitCompletion(p.Path)
	if err := checkPath(dir); err != nil {
		return out, err
	}
	out.Dir = dir
	a, err := s.actor(c, p.Mode)
	if err != nil {
		return out, err
	}
	if s.locked(dir) {
		return out, nil
	}
	err = beneath.As(a.cred, func() error {
		fd, err := beneath.OpenAbs(dir, syscall.O_RDONLY|syscall.O_DIRECTORY)
		if err != nil {
			return err
		}
		f := os.NewFile(uintptr(fd), dir)
		defer f.Close()
		dirents, err := f.ReadDir(maxNames)
		if err != nil && !errors.Is(err, io.EOF) {
			return beneath.Explain(err)
		}
		sortDirents(dirents)
		for _, d := range dirents {
			name := d.Name()
			if !strings.HasPrefix(name, prefix) || (strings.HasPrefix(name, ".") && !strings.HasPrefix(prefix, ".")) {
				continue
			}
			if len(out.Matches) == maxCompletions {
				out.Truncated = true
				break
			}
			isDir := d.IsDir()
			if d.Type()&os.ModeSymlink != 0 {
				if tfd, tst, err := openPath(path.Join(dir, name)); err == nil {
					isDir = tst.isDir
					_ = syscall.Close(tfd)
				}
			}
			out.Matches = append(out.Matches, protocol.FilesCompleteResultMatchesElem{Name: name, Dir: isDir})
		}
		return nil
	})
	if err != nil && !errors.Is(err, beneath.ErrDenied) && !errors.Is(err, beneath.ErrNotFound) {
		return out, fsError(err, dir)
	}
	out.Common = commonPrefix(out.Matches)
	return out, nil
}

// Limits for search, as PLAN.md 5.11.1 has them.
const (
	maxResults     = 1000
	searchDeadline = 10 * time.Second
)

// skipOnSearch are the pseudo file systems find has no business in.
var skipOnSearch = []string{"/proc", "/sys", "/dev"}

// Search is find . -xdev -iname: names under a folder that match, as the
// account in use, on one file system, skipping /proc, /sys and /dev, up to
// 1,000 results or 10 seconds.
func (s *Service) Search(ctx context.Context, c rpc.Caller, p protocol.FilesSearchParams) (protocol.FilesSearchResult, error) {
	out := protocol.FilesSearchResult{Results: []protocol.FilesSearchResultResultsElem{}}
	if err := checkPath(p.Path); err != nil {
		return out, err
	}
	a, err := s.actor(c, p.Mode)
	if err != nil {
		return out, err
	}
	match := matcher(p.Query)
	ctx, cancel := context.WithTimeout(ctx, searchDeadline)
	defer cancel()
	var w *walker
	err = beneath.As(a.cred, func() error {
		fd, st, err := openTree(p.Path)
		if err != nil {
			return err
		}
		defer syscall.Close(fd)
		real, _ := beneath.RealPath(fd)
		w = &walker{ctx: ctx, dev: st.dev,
			skip: func(q string) bool {
				for _, d := range skipOnSearch {
					if under(q, d) && !under(real, d) {
						return true
					}
				}
				return s.locked(q)
			},
			visit: func(_ int, q, name string, st fileStat) (bool, error) {
				if match(name) {
					if len(out.Results) == maxResults {
						out.Truncated = true
						return false, errWalkLimit
					}
					out.Results = append(out.Results, protocol.FilesSearchResultResultsElem{Path: q, Kind: st.kind()})
				}
				return true, nil
			}}
		return w.walk(fd, real)
	})
	if w != nil {
		out.Skipped = w.denied
	}
	switch {
	case errors.Is(err, errWalkLimit):
	case errors.Is(err, context.DeadlineExceeded):
		out.TimedOut = true
	case err != nil:
		return out, fsError(err, p.Path)
	}
	return out, nil
}
