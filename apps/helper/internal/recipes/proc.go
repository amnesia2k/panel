package recipes

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/url"
	"os"
	"path"
	"regexp"
	"strconv"
	"strings"
)

// The probes behind "Other apps on this server": what runs (from /proc and
// Docker) and what an app folder holds. All read-only.

// ProcessInfo is one running process.
type ProcessInfo struct {
	PID, PPID int
	UID       int
	// User is the account's name, or the uid when no account has it.
	User string
	// Comm is the kernel's short name ("node"); Cmdline the full one.
	Comm    string
	Cmdline string
	// Cwd is the folder it runs in, "" when unreadable.
	Cwd string
	// Unit is the systemd service it belongs to ("api.service"), if any.
	Unit string
	// InContainer is a process inside a Docker (or other) container;
	// Containers reports those.
	InContainer bool
	// PM2Daemon is PM2's own "God Daemon"; its children are PM2's apps.
	PM2Daemon bool
	// PM2Name is the app name PM2 gave a child process, "" otherwise.
	PM2Name string
}

// ContainerInfo is one Docker container.
type ContainerInfo struct {
	Name    string
	State   string // running, exited, ...
	Project string // Compose's project, "" outside Compose
	// Dir is the folder Compose ran in, from its label.
	Dir   string
	Ports []int // published on the host
}

// AppFolder is what a folder holds that says it is an app.
type AppFolder struct {
	// Files are the known app files it has: package.json, compose.yaml, ...
	Files []string
	// Repo is the Git remote "origin" with any password or token removed;
	// Branch the checked-out branch. Both "" outside Git.
	Repo, Branch string
}

// appFiles are what makes a folder an app's: the files runtime detection
// looks for when the panel deploys one.
var appFiles = []string{
	".git", "package.json", "compose.yaml", "compose.yml", "docker-compose.yml", "docker-compose.yaml",
	"Dockerfile", "ecosystem.config.js", "ecosystem.config.cjs", "requirements.txt", "pyproject.toml",
	"go.mod", "Procfile", "artisan", "composer.json", "Gemfile",
}

// maxProcFile bounds one /proc or Git file read: a long command line or a
// big environment is cut, never read whole.
const maxProcFile = 256 << 10

// Processes reads /proc. It never runs anything the processes' owners
// control: /proc is the kernel's.
func (p SystemProber) Processes(context.Context) ([]ProcessInfo, error) {
	entries, err := os.ReadDir(p.Root + "/proc")
	if err != nil {
		return nil, err
	}
	names := map[int]string{}
	if accounts, err := p.accounts(); err == nil {
		for _, a := range accounts {
			names[a.uid] = a.name
		}
	}
	var procs []ProcessInfo
	daemons := map[int]bool{}
	for _, e := range entries {
		pid, err := strconv.Atoi(e.Name())
		if err != nil {
			continue
		}
		proc, ok := p.process(pid, names)
		if !ok {
			continue // it ended while we read
		}
		if proc.PM2Daemon {
			daemons[pid] = true
		}
		procs = append(procs, proc)
	}
	// PM2 passes each app its name in the environment. Only that one
	// variable is kept: the rest may hold the app's secrets.
	for i := range procs {
		if daemons[procs[i].PPID] {
			procs[i].PM2Name = environValue(p.readProc(procs[i].PID, "environ"), "name")
		}
	}
	return procs, nil
}

func (p SystemProber) readProc(pid int, file string) []byte {
	// #nosec G304 -- a number and one of the fixed names below (stat, status,
	// cmdline, cgroup, environ) under /proc: no caller chooses the path.
	f, err := os.Open(p.Root + "/proc/" + strconv.Itoa(pid) + "/" + file)
	if err != nil {
		return nil
	}
	defer f.Close()
	b, _ := io.ReadAll(io.LimitReader(f, maxProcFile))
	return b
}

func (p SystemProber) process(pid int, names map[int]string) (ProcessInfo, bool) {
	comm, ppid, ok := ParseProcStat(p.readProc(pid, "stat"))
	if !ok {
		return ProcessInfo{}, false
	}
	proc := ProcessInfo{PID: pid, PPID: ppid, Comm: comm, UID: ParseProcUID(p.readProc(pid, "status"))}
	proc.User = names[proc.UID]
	if proc.User == "" {
		proc.User = strconv.Itoa(proc.UID)
	}
	proc.Cmdline = strings.TrimSpace(strings.ReplaceAll(string(p.readProc(pid, "cmdline")), "\x00", " "))
	proc.Cwd, _ = os.Readlink(p.Root + "/proc/" + strconv.Itoa(pid) + "/cwd")
	proc.Unit, proc.InContainer = ParseCgroup(p.readProc(pid, "cgroup"))
	proc.PM2Daemon = IsPM2Daemon(proc.Cmdline)
	return proc, true
}

// ParseProcStat reads /proc/<pid>/stat: "12 (node server) S 1 ...". The
// name can hold spaces and parentheses, so it ends at the last ")".
func ParseProcStat(b []byte) (comm string, ppid int, ok bool) {
	s := string(b)
	open, end := strings.Index(s, "("), strings.LastIndex(s, ")")
	if open < 0 || end < open {
		return "", 0, false
	}
	f := strings.Fields(s[end+1:])
	if len(f) < 2 {
		return "", 0, false
	}
	n, err := strconv.Atoi(f[1])
	if err != nil {
		return "", 0, false
	}
	return s[open+1 : end], n, true
}

// ParseProcUID reads the real uid from /proc/<pid>/status ("Uid: 1000 ...").
func ParseProcUID(b []byte) int {
	for _, line := range strings.Split(string(b), "\n") {
		if rest, ok := strings.CutPrefix(line, "Uid:"); ok {
			if f := strings.Fields(rest); len(f) > 0 {
				n, _ := strconv.Atoi(f[0])
				return n
			}
		}
	}
	return 0
}

// containerCgroup marks a process inside a container runtime's cgroup.
var containerCgroup = regexp.MustCompile(`docker|containerd|libpod|kubepods|lxc`)

// ParseCgroup reads /proc/<pid>/cgroup: the systemd service a process
// belongs to (the innermost ".service" in its path) and whether it runs in
// a container. cgroup v2 has one "0::" line; v1 has a "name=systemd" one.
func ParseCgroup(b []byte) (unit string, container bool) {
	var cg string
	for _, line := range strings.Split(string(b), "\n") {
		if rest, ok := strings.CutPrefix(line, "0::"); ok {
			cg = rest
			break
		}
		if _, rest, ok := strings.Cut(line, ":name=systemd:"); ok {
			cg = rest
		}
	}
	if containerCgroup.MatchString(cg) {
		return "", true
	}
	parts := strings.Split(cg, "/")
	for i := len(parts) - 1; i >= 0; i-- {
		// user@1000.service holds a person's whole session, not one app.
		if strings.HasSuffix(parts[i], ".service") && !strings.HasPrefix(parts[i], "user@") {
			return parts[i], false
		}
	}
	return "", false
}

// IsPM2Daemon recognises PM2's daemon by the title it sets itself:
// "PM2 v5.3.1: God Daemon (/home/ola/.pm2)".
func IsPM2Daemon(cmdline string) bool {
	return strings.HasPrefix(cmdline, "PM2 v") && strings.Contains(cmdline, "God Daemon")
}

// environValue finds one variable in /proc/<pid>/environ.
func environValue(b []byte, key string) string {
	for _, kv := range bytes.Split(b, []byte{0}) {
		if v, ok := bytes.CutPrefix(kv, []byte(key+"=")); ok {
			return string(v)
		}
	}
	return ""
}

// Containers asks Docker for every container and its Compose labels.
func (p SystemProber) Containers(ctx context.Context) ([]ContainerInfo, error) {
	if _, err := os.Stat(p.Root + dockerSocket); errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	out, err := p.run(ctx, dockerBin, "ps", "--all", "--no-trunc", "--format", "{{json .}}")
	if err != nil {
		return nil, err
	}
	return ParseDockerPS(out), nil
}

// publishedPort finds the host side of "0.0.0.0:8080->80/tcp".
var publishedPort = regexp.MustCompile(`:(\d{1,5})->`)

// ParseDockerPS reads `docker ps --format '{{json .}}'`: one object a line,
// with the labels as "key=value,key=value".
func ParseDockerPS(out []byte) []ContainerInfo {
	var list []ContainerInfo
	for _, line := range strings.Split(string(out), "\n") {
		var c struct{ Names, State, Labels, Ports string }
		if json.Unmarshal([]byte(line), &c) != nil {
			continue
		}
		info := ContainerInfo{Name: c.Names, State: c.State}
		for _, kv := range strings.Split(c.Labels, ",") {
			k, v, _ := strings.Cut(kv, "=")
			switch k {
			case "com.docker.compose.project":
				info.Project = v
			case "com.docker.compose.project.working_dir":
				info.Dir = v
			}
		}
		seen := map[int]bool{}
		for _, m := range publishedPort.FindAllStringSubmatch(c.Ports, -1) {
			if n, err := strconv.Atoi(m[1]); err == nil && !seen[n] {
				seen[n] = true
				info.Ports = append(info.Ports, n)
			}
		}
		list = append(list, info)
	}
	return list
}

// AppFolderInfo looks at a folder's files without running anything in it
// (Git's config can run commands, so git itself is never run as root
// here). It only checks which files exist, and reads .git/HEAD and
// .git/config for the branch and the remote, never through a link.
func (p SystemProber) AppFolderInfo(_ context.Context, dir string) (AppFolder, error) {
	var out AppFolder
	for _, name := range appFiles {
		if _, err := os.Lstat(p.Root + path.Join(dir, name)); err == nil {
			out.Files = append(out.Files, name)
		}
	}
	gitDir := path.Join(dir, ".git")
	if info, err := os.Lstat(p.Root + gitDir); err != nil || !info.IsDir() {
		return out, nil
	}
	out.Branch = ParseGitHead(p.readPlain(gitDir + "/HEAD"))
	out.Repo = RedactRemote(ParseGitOrigin(p.readPlain(gitDir + "/config")))
	return out, nil
}

// readPlain reads a small regular file, refusing a link at the last step
// (openNoFollow) so a link planted in the folder can't point root at
// another file. A link swapped in higher up could still lead elsewhere,
// but only a branch name or a remote line would come out of it.
func (p SystemProber) readPlain(file string) []byte {
	f, err := openNoFollow(p.Root + file)
	if err != nil {
		return nil
	}
	defer f.Close()
	if info, err := f.Stat(); err != nil || !info.Mode().IsRegular() {
		return nil
	}
	b, _ := io.ReadAll(io.LimitReader(f, maxProcFile))
	return b
}

// ParseGitHead reads .git/HEAD: "ref: refs/heads/main" is on main; a bare
// commit (a detached checkout) has no branch.
// A checkout on a commit rather than a branch (a release deployed by its
// commit) reads "@" and the short commit, as shell prompts show it.
func ParseGitHead(b []byte) string {
	head := strings.TrimSpace(string(b))
	if ref, ok := strings.CutPrefix(head, "ref: refs/heads/"); ok {
		if ValidBranch(ref) {
			return ref
		}
		return ""
	}
	if commitPattern.MatchString(head) {
		return "@" + short(head)
	}
	return ""
}

// ParseGitOrigin finds `url = ...` under [remote "origin"] in .git/config.
func ParseGitOrigin(b []byte) string {
	inOrigin := false
	for _, line := range strings.Split(string(b), "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "[") {
			inOrigin = strings.ReplaceAll(line, " ", "") == `[remote"origin"]`
			continue
		}
		if !inOrigin {
			continue
		}
		if k, v, ok := strings.Cut(line, "="); ok && strings.TrimSpace(k) == "url" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

// RedactRemote removes what must never reach a page: a token or password
// in an HTTPS remote ("https://ghp_x@github.com/a/b"). An SSH remote keeps
// its user ("git@github.com:a/b"), which is no secret.
func RedactRemote(raw string) string {
	if raw == "" || !strings.Contains(raw, "://") {
		return raw
	}
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	if u.User != nil {
		if u.Scheme == "ssh" {
			u.User = url.User(u.User.Username())
		} else {
			u.User = nil
		}
	}
	return u.String()
}
