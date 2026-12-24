// Package logs implements the logs.* methods and system.schedules: the
// systemd journal (filtered and followed by cursor), the log files under
// /var/log and PM2's log folders (read only beneath those folders, newest
// lines first), and what runs on a schedule (systemd timers and cron).
package logs

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"slices"
	"strconv"
	"strings"
	"time"

	"panel/helper/internal/beneath"
	"panel/helper/internal/execx"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

const (
	journalctlBin = "/usr/bin/journalctl"
	systemctlBin  = "/usr/bin/systemctl"

	readTimeout = 20 * time.Second
	// maxJournalOutput bounds one journal answer (5,000 lines of JSON).
	maxJournalOutput = 32 << 20
	// maxTailBytes is how much of a log file's end is read: plenty for
	// 5,000 lines, and a 10 GB access log never comes into memory.
	maxTailBytes = 2 << 20
	// maxFiles caps the list; /var/log on a busy server can hold thousands.
	maxFiles = 2000
	// maxDepth is how deep /var/log is walked (/var/log/nginx/site/x.log).
	maxDepth = 3
)

// Runner runs a read-only command and returns its output; tests replace it.
type Runner func(ctx context.Context, path string, args ...string) ([]byte, error)

// Service reads logs.
type Service struct {
	Run Runner
	// Root is prepended to every path, for tests.
	Root string
}

// New creates the service.
func New() *Service { return &Service{Run: run} }

// Register adds the methods.
func (s *Service) Register(srv *rpc.Server) {
	rpc.Register(srv, protocol.MethodLogsJournal, s.Journal)
	rpc.Register(srv, protocol.MethodLogsFiles, s.Files)
	rpc.Register(srv, protocol.MethodLogsFile, s.File)
	rpc.Register(srv, protocol.MethodSystemSchedules, s.Schedules)
}

// Journal returns journal lines, oldest first, and a cursor to follow from.
func (s *Service) Journal(ctx context.Context, _ rpc.Caller, p protocol.LogsJournalParams) (protocol.LogsJournalResult, error) {
	raw, err := s.Run(ctx, journalctlBin, JournalArgs(p)...)
	if err != nil {
		return protocol.LogsJournalResult{}, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't read the journal: %v", err)
	}
	entries, cursor := ParseJournal(raw)
	out := protocol.LogsJournalResult{Entries: entries}
	switch {
	case cursor != "":
		out.Cursor = &cursor
	case p.After != nil:
		// Nothing new: keep following from the same place.
		out.Cursor = p.After
	}
	return out, nil
}

// JournalArgs builds journalctl's arguments; every value was checked by
// the schema (unit pattern, priority range, since enum).
func JournalArgs(p protocol.LogsJournalParams) []string {
	args := []string{"--output=json", "--no-pager", "--quiet", "--lines=" + strconv.Itoa(p.Lines)}
	if p.Unit != nil && *p.Unit != "" {
		args = append(args, "--unit="+*p.Unit)
	}
	if p.Priority != nil {
		args = append(args, "--priority=0.."+strconv.Itoa(*p.Priority))
	}
	if p.Since != nil {
		if *p.Since == protocol.LogsJournalParamsSinceBoot {
			args = append(args, "--boot")
		} else {
			args = append(args, "--since=-"+string(*p.Since))
		}
	}
	if p.After != nil && *p.After != "" {
		args = append(args, "--after-cursor="+*p.After)
	}
	return args
}

// Files lists the log files the panel may open, newest change first.
func (s *Service) Files(_ context.Context, _ rpc.Caller, _ rpc.NoParams) (protocol.LogsFilesResult, error) {
	var files []protocol.LogFile
	s.walk("/var/log", 0, &files)
	for _, dir := range s.pm2Dirs() {
		s.walk(dir, maxDepth, &files)
	}
	slices.SortFunc(files, func(a, b protocol.LogFile) int { return strings.Compare(b.Modified, a.Modified) })
	if len(files) > maxFiles {
		files = files[:maxFiles]
	}
	if files == nil {
		files = []protocol.LogFile{}
	}
	return protocol.LogsFilesResult{Files: files}, nil
}

// File returns the newest lines of one log file. The path must lie in an
// allowed folder, and is opened beneath that folder, so a link can't lead
// out of it.
func (s *Service) File(_ context.Context, _ rpc.Caller, p protocol.LogsFileParams) (protocol.LogsFileResult, error) {
	root, rel, ok := AllowedRoot(p.Path)
	if !ok {
		return protocol.LogsFileResult{}, rpc.Errorf(protocol.RpcErrorCodeForbidden,
			"%s isn't a log file the panel opens: only files in /var/log and PM2's log folders.", p.Path)
	}
	dir, err := beneath.Open(s.Root + root)
	if err != nil {
		return protocol.LogsFileResult{}, readError(p.Path, err)
	}
	defer func() { _ = dir.Close() }()
	data, size, err := dir.ReadTail(rel, maxTailBytes)
	if err != nil {
		return protocol.LogsFileResult{}, readError(p.Path, err)
	}
	text, cut := LastLines(data, p.Lines, size > int64(len(data)))
	out := protocol.LogsFileResult{Path: p.Path, Size: int(size), Text: strings.ToValidUTF8(text, "?")}
	if cut {
		out.Truncated = &cut
	}
	return out, nil
}

func readError(p string, err error) error {
	switch {
	case errors.Is(err, beneath.ErrNotFound):
		return rpc.Errorf(protocol.RpcErrorCodeNotFound, "%s doesn't exist (any more).", p)
	case errors.Is(err, beneath.ErrOutside):
		return rpc.Errorf(protocol.RpcErrorCodeForbidden, "%s leads outside its folder, so it isn't opened.", p)
	case errors.Is(err, beneath.ErrIsFolder), errors.Is(err, beneath.ErrNotFile):
		return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%s isn't a file.", p)
	}
	return rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't read %s: %v", p, err)
}

// AllowedRoot splits a path into the allowed folder it lies in and the
// rest: /var/log, /root/.pm2/logs, or /home/<user>/.pm2/logs.
func AllowedRoot(p string) (root, rel string, ok bool) {
	if !path.IsAbs(p) || path.Clean(p) != p {
		return "", "", false
	}
	if rest, found := strings.CutPrefix(p, "/var/log/"); found {
		return "/var/log", rest, beneath.ValidRelPath(rest) && rest != ""
	}
	if rest, found := strings.CutPrefix(p, "/root/.pm2/logs/"); found {
		return "/root/.pm2/logs", rest, beneath.ValidRelPath(rest) && rest != ""
	}
	if rest, found := strings.CutPrefix(p, "/home/"); found {
		user, after, _ := strings.Cut(rest, "/")
		if rel, found := strings.CutPrefix(after, ".pm2/logs/"); found && validUser(user) && beneath.ValidRelPath(rel) && rel != "" {
			return "/home/" + user + "/.pm2/logs", rel, true
		}
	}
	return "", "", false
}

func validUser(name string) bool {
	if name == "" || len(name) > 32 || strings.HasPrefix(name, ".") {
		return false
	}
	for _, r := range name {
		if !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '-' || r == '_' || r == '.') {
			return false
		}
	}
	return true
}

// LastLines keeps the last n lines. A partial first line (the read began
// mid-line) is dropped when the file was cut.
func LastLines(data []byte, n int, cut bool) (string, bool) {
	text := string(data)
	if cut {
		if i := strings.IndexByte(text, '\n'); i >= 0 {
			text = text[i+1:]
		}
	}
	lines := strings.SplitAfter(text, "\n")
	if lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	if len(lines) > n {
		lines = lines[len(lines)-n:]
		cut = true
	}
	return strings.Join(lines, ""), cut
}

// skipped are files that aren't text logs: compressed rotations and the
// binary login records.
func skipped(name string) bool {
	for _, ext := range []string{".gz", ".xz", ".zst", ".bz2", ".journal", ".journal~"} {
		if strings.HasSuffix(name, ext) {
			return true
		}
	}
	return slices.Contains([]string{"wtmp", "btmp", "lastlog", "faillog"}, name)
}

// walk adds the text log files under dir, never following a link.
func (s *Service) walk(dir string, depth int, files *[]protocol.LogFile) {
	if depth > maxDepth || len(*files) >= maxFiles {
		return
	}
	entries, err := os.ReadDir(s.Root + dir)
	if err != nil {
		return
	}
	for _, e := range entries {
		full := dir + "/" + e.Name()
		switch {
		case e.Type()&fs.ModeSymlink != 0:
			continue
		case e.IsDir():
			if e.Name() != "journal" {
				s.walk(full, depth+1, files)
			}
		case e.Type().IsRegular() && !skipped(e.Name()):
			info, err := e.Info()
			if err != nil {
				continue
			}
			*files = append(*files, protocol.LogFile{
				Path: full, Size: int(info.Size()), Modified: info.ModTime().UTC().Format(time.RFC3339), Group: group(full),
			})
		}
	}
}

func group(p string) protocol.LogFileGroup {
	switch {
	case strings.HasPrefix(p, "/var/log/nginx/"):
		return protocol.LogFileGroupNginx
	case strings.Contains(p, "/.pm2/logs/"):
		return protocol.LogFileGroupPm2
	case strings.HasPrefix(p, "/var/log/"):
		return protocol.LogFileGroupSystem
	}
	return protocol.LogFileGroupOther
}

// pm2Dirs are the PM2 log folders that exist: root's and each person's.
func (s *Service) pm2Dirs() []string {
	var dirs []string
	candidates := []string{"/root/.pm2/logs"}
	if homes, err := os.ReadDir(s.Root + "/home"); err == nil {
		for _, h := range homes {
			if h.IsDir() && validUser(h.Name()) {
				candidates = append(candidates, "/home/"+h.Name()+"/.pm2/logs")
			}
		}
	}
	for _, d := range candidates {
		if info, err := os.Lstat(s.Root + d); err == nil && info.IsDir() {
			dirs = append(dirs, d)
		}
	}
	return dirs
}

func run(ctx context.Context, bin string, args ...string) ([]byte, error) {
	res, err := execx.Run(ctx, execx.Cmd{Path: bin, Args: args, Timeout: readTimeout, MaxOutput: maxJournalOutput})
	if err != nil {
		return nil, err
	}
	if res.ExitCode != 0 {
		msg := strings.TrimSpace(string(res.Stderr))
		if msg == "" {
			msg = fmt.Sprintf("exit status %d", res.ExitCode)
		}
		return nil, errors.New(msg)
	}
	return res.Stdout, nil
}
