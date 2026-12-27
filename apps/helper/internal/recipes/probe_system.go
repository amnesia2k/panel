package recipes

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"panel/helper/internal/execx"
)

// Commands the probes run, read-only, inside the helper.
const (
	sshdBin       = "/usr/sbin/sshd"
	ufwBin        = "/usr/sbin/ufw"
	journalctlBin = "/usr/bin/journalctl"
	dockerBin     = "/usr/bin/docker"
	dockerSocket  = "/run/docker.sock"
	runuserBin    = "/usr/sbin/runuser"
	psqlBin       = "/usr/bin/psql"
	mariadbBin    = "/usr/bin/mariadb"
)

// maxProbeOutput bounds command output read by probes. The SSH log scan
// can be long on a server bots knock on all day; a cut-off scan only
// misses older logins.
const maxProbeOutput = 16 << 20

// sshLoginWindow is how far back a key login counts as proof the key works.
const sshLoginWindow = "-7d"

// SimulateRemove asks apt what removing the packages would take with them.
func (p SystemProber) SimulateRemove(ctx context.Context, packages []string) ([]string, error) {
	out, err := p.run(ctx, aptGet, append([]string{"-s", "-q", "remove"}, packages...)...)
	if err != nil {
		return nil, err
	}
	return parseAptSim(out, "Remv"), nil
}

// Upgradable simulates `apt-get upgrade` on the current package lists,
// reusing the last answer while apt's state files are unchanged.
func (p SystemProber) Upgradable(ctx context.Context) ([]string, time.Duration, error) {
	stamp := p.aptStamp()
	if pkgs, ok := cachedUpgradable(stamp); ok {
		return slices.Clone(pkgs), p.listsAge(), nil
	}
	out, err := p.run(ctx, aptGet, "-s", "-q", "-o", neverPhased, "upgrade")
	if err != nil {
		return nil, 0, err
	}
	pkgs := parseAptSim(out, "Inst")
	// Stamped before the run: a change during it makes the next call miss.
	storeUpgradable(stamp, pkgs)
	return slices.Clone(pkgs), p.listsAge(), nil
}

// parseAptSim reads "Inst name [old] (new ...)" / "Remv name [old]" lines.
func parseAptSim(out []byte, verb string) []string {
	var names []string
	sc := bufio.NewScanner(bytes.NewReader(out))
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) >= 2 && f[0] == verb && !slices.Contains(names, f[1]) {
			names = append(names, f[1])
		}
	}
	return names
}

// listsAge is how long ago `apt-get update` last fetched a Release file.
// No lists at all counts as very old.
func (p SystemProber) listsAge() time.Duration {
	entries, err := os.ReadDir(p.Root + "/var/lib/apt/lists")
	if err != nil {
		return time.Duration(1<<62 - 1)
	}
	var newest time.Time
	for _, e := range entries {
		if !strings.HasSuffix(e.Name(), "Release") {
			continue
		}
		if info, err := e.Info(); err == nil && info.ModTime().After(newest) {
			newest = info.ModTime()
		}
	}
	if newest.IsZero() {
		return time.Duration(1<<62 - 1)
	}
	return time.Since(newest)
}

// account is one /etc/passwd line.
type account struct {
	name, home string
	uid, gid   int
}

func (p SystemProber) accounts() ([]account, error) {
	data, err := os.ReadFile(p.Root + "/etc/passwd")
	if err != nil {
		return nil, err
	}
	var out []account
	for _, line := range strings.Split(string(data), "\n") {
		f := strings.Split(line, ":")
		if len(f) < 7 {
			continue
		}
		uid, err1 := strconv.Atoi(f[2])
		gid, err2 := strconv.Atoi(f[3])
		if err1 != nil || err2 != nil {
			continue
		}
		out = append(out, account{name: f[0], home: f[5], uid: uid, gid: gid})
	}
	return out, nil
}

// group is one /etc/group line.
type group struct {
	name    string
	gid     int
	members []string
}

func (p SystemProber) groups() ([]group, error) {
	data, err := os.ReadFile(p.Root + "/etc/group")
	if err != nil {
		return nil, err
	}
	var out []group
	for _, line := range strings.Split(string(data), "\n") {
		f := strings.Split(line, ":")
		if len(f) < 4 {
			continue
		}
		gid, err := strconv.Atoi(f[2])
		if err != nil {
			continue
		}
		g := group{name: f[0], gid: gid}
		for _, m := range strings.Split(f[3], ",") {
			if m != "" {
				g.members = append(g.members, m)
			}
		}
		out = append(out, g)
	}
	return out, nil
}

// User reads the local account files. Accounts that only exist in LDAP or
// SSSD aren't local, and user.create would make a local one beside them.
func (p SystemProber) User(_ context.Context, name string) (UserInfo, error) {
	accts, err := p.accounts()
	if err != nil {
		return UserInfo{}, err
	}
	grps, err := p.groups()
	if err != nil {
		return UserInfo{}, err
	}
	i := slices.IndexFunc(accts, func(a account) bool { return a.name == name })
	if i < 0 {
		return UserInfo{}, nil
	}
	uid := accts[i].uid
	info := UserInfo{Exists: true, Home: accts[i].home, System: uid < firstPersonUID || uid > lastPersonUID}
	for _, g := range grps {
		if g.gid == accts[i].gid || slices.Contains(g.members, name) {
			info.Groups = append(info.Groups, g.name)
		}
	}
	sort.Strings(info.Groups)
	return info, nil
}

// People lists the people's accounts (UID 1000 to 59999), admins marked.
func (p SystemProber) People(ctx context.Context) ([]Person, error) {
	accts, err := p.accounts()
	if err != nil {
		return nil, err
	}
	admins, err := p.AdminUsers(ctx)
	if err != nil {
		return nil, err
	}
	var out []Person
	for _, a := range accts {
		if a.uid >= firstPersonUID && a.uid <= lastPersonUID && !slices.ContainsFunc(out, func(x Person) bool { return x.Name == a.name }) {
			out = append(out, Person{Name: a.name, Admin: slices.Contains(admins, a.name)})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

// AdminUsers lists everyone but root in the admin groups.
func (p SystemProber) AdminUsers(_ context.Context) ([]string, error) {
	accts, err := p.accounts()
	if err != nil {
		return nil, err
	}
	grps, err := p.groups()
	if err != nil {
		return nil, err
	}
	var out []string
	add := func(n string) {
		if n != "root" && !slices.Contains(out, n) {
			out = append(out, n)
		}
	}
	for _, g := range grps {
		if !slices.Contains(p.AdminGroups, g.name) {
			continue
		}
		for _, m := range g.members {
			add(m)
		}
		for _, a := range accts {
			if a.gid == g.gid {
				add(a.name)
			}
		}
	}
	sort.Strings(out)
	return out, nil
}

// SSHKeyLogins scans sshd's journal for "Accepted publickey for <user>",
// for the given users only. OpenSSH 9.8+ logs from sshd-session, older
// versions from sshd.
//
// journalctl filters with --grep, and with --lines it reads backwards from
// the newest entry and stops at the first match: a server on the internet
// logs bots guessing passwords all day, and reading a week of them took
// 20 s on a production server, past the probe's time limit. Matching only
// the given users keeps other key logins (root, a deploy bot) from using up
// the line. A journalctl built without pattern matching refuses --grep, so
// then every line is read as before.
func (p SystemProber) SSHKeyLogins(ctx context.Context, users []string) ([]string, error) {
	if len(users) == 0 {
		return nil, nil
	}
	args := []string{"--quiet", "--no-pager", "--output=cat",
		"--since=" + sshLoginWindow, "--identifier=sshd", "--identifier=sshd-session"}
	res, err := execx.Run(ctx, execx.Cmd{
		Path:    journalctlBin,
		Args:    append(args, "--case-sensitive=true", "--lines=1", "--grep="+keyLoginPattern(users)),
		Timeout: sshScanTimeout, MaxOutput: maxProbeOutput,
	})
	if err != nil {
		return nil, fmt.Errorf("journalctl: %w", err)
	}
	switch {
	case res.ExitCode == 0:
		return ParseKeyLogins(res.Stdout), nil
	case grepFoundNothing(res):
		return nil, nil
	}
	res, err = execx.Run(ctx, execx.Cmd{Path: journalctlBin, Args: args, Timeout: sshScanTimeout, MaxOutput: maxProbeOutput})
	if err != nil {
		return nil, fmt.Errorf("journalctl: %w", err)
	}
	if res.ExitCode != 0 {
		return nil, fmt.Errorf("journalctl exited %d: %s", res.ExitCode, lastLine(res.Stderr))
	}
	return ParseKeyLogins(res.Stdout), nil
}

// sshScanTimeout gives the SSH log scan longer than other probes while
// leaving the rest of the plan room inside the API's 30 s helper call.
const sshScanTimeout = 20 * time.Second

// keyLoginPattern matches a key login by one of users. journalctl's --grep
// is PCRE2; QuoteMeta's escapes mean the same there.
func keyLoginPattern(users []string) string {
	quoted := make([]string, len(users))
	for i, u := range users {
		quoted[i] = regexp.QuoteMeta(u)
	}
	return "^" + keyLoginMarker + "(?:" + strings.Join(quoted, "|") + ") "
}

// grepFoundNothing: journalctl exits 1 with nothing on stderr when --grep
// matched no line. Refusing the option (no pattern matching built in, or
// an older journalctl) also exits 1 but says why on stderr.
func grepFoundNothing(res execx.Result) bool {
	return res.ExitCode == 1 && len(bytes.TrimSpace(res.Stderr)) == 0
}

// keyLoginMarker starts the line sshd logs for a key login.
const keyLoginMarker = "Accepted publickey for "

// ParseKeyLogins finds users in "Accepted publickey for alice from ..." lines.
func ParseKeyLogins(out []byte) []string {
	const marker = keyLoginMarker
	var users []string
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(make([]byte, 64<<10), 1<<20)
	for sc.Scan() {
		line := sc.Text()
		i := strings.Index(line, marker)
		if i < 0 {
			continue
		}
		f := strings.Fields(line[i+len(marker):])
		if len(f) > 0 && !slices.Contains(users, f[0]) {
			users = append(users, f[0])
		}
	}
	return users
}

// SSHPorts asks sshd for its effective settings. Without sshd there is no
// SSH to protect; if sshd can't report (missing host keys), 22 is assumed,
// since allowing a port too many is safe and too few locks people out.
func (p SystemProber) SSHPorts(ctx context.Context) ([]int, error) {
	if _, err := os.Stat(p.Root + sshdBin); errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	out, err := p.run(ctx, sshdBin, "-T")
	if err != nil {
		return []int{22}, nil //nolint:nilerr // see above
	}
	ports := ParseSSHDPorts(out)
	if len(ports) == 0 {
		return []int{22}, nil
	}
	return ports, nil
}

// ParseSSHDPorts reads "port 22" lines from sshd -T.
func ParseSSHDPorts(out []byte) []int {
	var ports []int
	sc := bufio.NewScanner(bytes.NewReader(out))
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) == 2 && f[0] == "port" {
			if n, err := strconv.Atoi(f[1]); err == nil && !slices.Contains(ports, n) {
				ports = append(ports, n)
			}
		}
	}
	return ports
}

// PanelPort is from the config file.
func (p SystemProber) PanelPort() int { return p.PanelPortNumber }

// Firewall reads UFW's status and the rules it has been given (`show
// added` lists them even while the firewall is off).
func (p SystemProber) Firewall(ctx context.Context) (FirewallState, error) {
	if _, err := os.Stat(p.Root + ufwBin); errors.Is(err, fs.ErrNotExist) {
		return FirewallState{}, nil
	}
	status, err := p.run(ctx, ufwBin, "status")
	if err != nil {
		return FirewallState{}, err
	}
	added, err := p.run(ctx, ufwBin, "show", "added")
	if err != nil {
		return FirewallState{}, err
	}
	return FirewallState{
		Installed: true,
		Active:    bytes.Contains(status, []byte("Status: active")),
		Rules:     ParseUFWAdded(added),
	}, nil
}

// ParseUFWAdded reads "ufw allow 22/tcp" lines into "allow 22/tcp".
func ParseUFWAdded(out []byte) []string {
	var rules []string
	sc := bufio.NewScanner(bytes.NewReader(out))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if rest, ok := strings.CutPrefix(line, "ufw "); ok {
			rules = append(rules, rest)
		}
	}
	return rules
}

// Swap reads /proc/swaps and the free space on /.
func (p SystemProber) Swap(_ context.Context) (SwapState, error) {
	data, err := os.ReadFile(p.Root + "/proc/swaps")
	if err != nil {
		return SwapState{}, err
	}
	st := ParseProcSwaps(data)
	free, err := freeBytes(p.Root + "/")
	if err != nil {
		return SwapState{}, err
	}
	st.FreeBytes = free
	meminfo, err := os.ReadFile(p.Root + "/proc/meminfo")
	if err != nil {
		return SwapState{}, err
	}
	st.MemBytes = ParseMemTotal(meminfo)
	return st, nil
}

// ParseMemTotal reads "MemTotal: 1004532 kB" from /proc/meminfo.
func ParseMemTotal(data []byte) int64 {
	for _, line := range strings.Split(string(data), "\n") {
		f := strings.Fields(line)
		if len(f) >= 2 && f[0] == "MemTotal:" {
			kib, err := strconv.ParseInt(f[1], 10, 64)
			if err == nil {
				return kib << 10
			}
		}
	}
	return 0
}

// ParseProcSwaps reads "Filename Type Size Used Priority" (sizes in KiB).
func ParseProcSwaps(data []byte) SwapState {
	st := SwapState{Files: map[string]int64{}}
	lines := strings.Split(string(data), "\n")
	for _, line := range lines[min(1, len(lines)):] {
		f := strings.Fields(line)
		if len(f) < 3 {
			continue
		}
		kib, err := strconv.ParseInt(f[2], 10, 64)
		if err != nil {
			continue
		}
		// /proc/swaps escapes spaces in paths as \040.
		path := strings.ReplaceAll(f[0], `\040`, " ")
		st.Files[path] = kib << 10
		st.TotalBytes += kib << 10
	}
	return st
}

// Hostname reads /etc/hostname, the static name hostnamectl sets.
func (p SystemProber) Hostname(_ context.Context) (string, error) {
	data, err := os.ReadFile(p.Root + "/etc/hostname")
	if errors.Is(err, fs.ErrNotExist) {
		return os.Hostname()
	}
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(data)), nil
}

// OS parses /etc/os-release.
func (p SystemProber) OS(_ context.Context) (OSRelease, error) {
	data, err := os.ReadFile(p.Root + "/etc/os-release")
	if err != nil {
		return OSRelease{}, err
	}
	return ParseOSRelease(data), nil
}

// ParseOSRelease reads the KEY=value lines the panel needs.
func ParseOSRelease(data []byte) OSRelease {
	var r OSRelease
	for _, line := range strings.Split(string(data), "\n") {
		k, v, ok := strings.Cut(strings.TrimSpace(line), "=")
		if !ok {
			continue
		}
		v = strings.Trim(v, `"'`)
		switch k {
		case "ID":
			r.ID = v
		case "VERSION_CODENAME":
			r.Codename = v
		case "PRETTY_NAME":
			r.Pretty = v
		}
	}
	return r
}

// AptSourcesMentioning finds active (uncommented) apt sources naming host.
func (p SystemProber) AptSourcesMentioning(_ context.Context, host string) ([]string, error) {
	files := []string{"/etc/apt/sources.list"}
	entries, err := os.ReadDir(p.Root + "/etc/apt/sources.list.d")
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	for _, e := range entries {
		if e.Type().IsRegular() && (strings.HasSuffix(e.Name(), ".list") || strings.HasSuffix(e.Name(), ".sources")) {
			files = append(files, "/etc/apt/sources.list.d/"+e.Name())
		}
	}
	var out []string
	for _, f := range files {
		data, err := os.ReadFile(filepath.Clean(p.Root + f))
		if err != nil {
			continue
		}
		for _, line := range strings.Split(string(data), "\n") {
			line = strings.TrimSpace(line)
			if !strings.HasPrefix(line, "#") && strings.Contains(line, host) {
				out = append(out, f)
				break
			}
		}
	}
	return out, nil
}

// RunningContainers asks Docker. No socket means no daemon, so nothing runs.
func (p SystemProber) RunningContainers(ctx context.Context) (int, error) {
	if _, err := os.Stat(p.Root + dockerSocket); errors.Is(err, fs.ErrNotExist) {
		return 0, nil
	}
	out, err := p.run(ctx, dockerBin, "ps", "--quiet")
	if err != nil {
		return 0, err
	}
	return len(strings.Fields(string(out))), nil
}

// DirExists is true for a real directory, never a symlink to one.
func (p SystemProber) DirExists(_ context.Context, path string) (bool, error) {
	info, err := os.Lstat(p.Root + path)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return info.IsDir(), nil
}

// run runs a read-only command and returns stdout, failing on a non-zero
// exit with the last line it printed.
func (p SystemProber) run(ctx context.Context, path string, args ...string) ([]byte, error) {
	res, err := execx.Run(ctx, execx.Cmd{Path: path, Args: args, Timeout: probeTimeout, MaxOutput: maxProbeOutput})
	if err != nil {
		return nil, fmt.Errorf("%s: %w", filepath.Base(path), err)
	}
	if res.ExitCode != 0 {
		return nil, fmt.Errorf("%s exited %d: %s", filepath.Base(path), res.ExitCode, lastLine(res.Stderr))
	}
	return res.Stdout, nil
}

// maxHashedFile bounds FileSHA256: the biggest file the panel compares is
// nvm.sh (~290 KB).
const maxHashedFile = 4 << 20

// FileSHA256 hashes a regular file without following a symlink.
func (p SystemProber) FileSHA256(_ context.Context, path string) (string, bool, error) {
	info, err := os.Lstat(p.Root + path)
	if errors.Is(err, fs.ErrNotExist) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	if !info.Mode().IsRegular() || info.Size() > maxHashedFile {
		return "", true, nil
	}
	b, err := os.ReadFile(p.Root + path) // #nosec G304 -- a path the planner built, read-only.
	if err != nil {
		return "", true, err
	}
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:]), true, nil
}

// ListDir lists a real directory (not a symlink to one).
func (p SystemProber) ListDir(ctx context.Context, path string) ([]string, error) {
	if ok, err := p.DirExists(ctx, path); err != nil || !ok {
		return nil, err
	}
	entries, err := os.ReadDir(p.Root + path)
	if err != nil {
		return nil, err
	}
	names := make([]string, len(entries))
	for i, e := range entries {
		names[i] = e.Name()
	}
	return names, nil
}

// databaseQueries look a name up; the name is an identifier input
// (^[a-z_][a-z0-9_]{0,31}$), so it can't carry a quote into the SQL.
var databaseQueries = map[string]map[string]string{
	"postgres": {
		"database": "SELECT 1 FROM pg_database WHERE datname = '%s'",
		"user":     "SELECT 1 FROM pg_roles WHERE rolname = '%s'",
	},
	"mariadb": {
		"database": "SELECT 1 FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = '%s'",
		"user":     "SELECT 1 FROM mysql.user WHERE User = '%s' AND Host = 'localhost'",
	},
	"mysql": {
		"database": "SELECT 1 FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = '%s'",
		"user":     "SELECT 1 FROM mysql.user WHERE User = '%s' AND Host = 'localhost'",
	},
	// Redis and Valkey: an ACL account; the reply is empty when there's none.
	"redis":  {"user": "ACL GETUSER %s"},
	"valkey": {"user": "ACL GETUSER %s"},
}

// DatabaseHas runs one read-only query: psql as the postgres account
// (peer authentication), the mariadb client as root (unix_socket).
func (p SystemProber) DatabaseHas(ctx context.Context, engine, kind, name string) (bool, error) {
	q, ok := databaseQueries[engine][kind]
	if !ok || !identifierPattern.MatchString(name) {
		return false, fmt.Errorf("can't look up %s %s %q", engine, kind, name)
	}
	sql := fmt.Sprintf(q, name)
	var out []byte
	var err error
	switch engine {
	case "postgres":
		out, err = p.run(ctx, runuserBin, "-u", "postgres", "--", psqlBin, "-XtAq", "-c", sql)
	case "mysql":
		out, err = p.run(ctx, mysqlBin, "-NB", "-e", sql)
	case "redis", "valkey":
		return p.redisHasUser(ctx, engine, name)
	default:
		out, err = p.run(ctx, mariadbBin, "-NB", "-e", sql)
	}
	if err != nil {
		return false, err
	}
	return strings.TrimSpace(string(out)) == "1", nil
}

// redisHasUser asks the local Redis or Valkey for an account, as the
// default user: the recipes only add accounts to a server whose default
// account needs no password, the package's own setting.
func (p SystemProber) redisHasUser(ctx context.Context, engine, name string) (bool, error) {
	out, err := p.run(ctx, redisCli(engine), "-h", "127.0.0.1", "-p", "6379", "--raw", "ACL", "GETUSER", name)
	if err != nil {
		return false, err
	}
	text := strings.TrimSpace(string(out))
	if strings.HasPrefix(text, "NOAUTH") || strings.HasPrefix(text, "WRONGPASS") || strings.HasPrefix(text, "NOPERM") {
		return false, fmt.Errorf("%s asks for a password, so the panel can't manage its accounts; add the account with %s yourself", engine, filepath.Base(redisCli(engine)))
	}
	if strings.HasPrefix(text, "ERR") {
		return false, fmt.Errorf("%s: %s", engine, text)
	}
	return text != "", nil
}

// SSHConnectionsOnPort counts "Connection from A port B on C port N" lines,
// which sshd logs at LogLevel VERBOSE (the ssh-port recipe sets it).
func (p SystemProber) SSHConnectionsOnPort(ctx context.Context, port int) (int, error) {
	out, err := p.run(ctx, journalctlBin, "--quiet", "--no-pager", "--output=cat",
		"--since="+sshLoginWindow, "--identifier=sshd", "--identifier=sshd-session")
	if err != nil {
		return 0, err
	}
	return CountConnectionsOnPort(out, port), nil
}

// CountConnectionsOnPort reads sshd's VERBOSE connection lines.
func CountConnectionsOnPort(out []byte, port int) int {
	suffix := " port " + strconv.Itoa(port)
	n := 0
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(make([]byte, 64<<10), 1<<20)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		// "... on 10.0.0.5 port 2222 rdomain """ on newer OpenSSH.
		line, _, _ = strings.Cut(line, " rdomain ")
		if strings.HasPrefix(line, "Connection from ") && strings.Contains(line, " on ") && strings.HasSuffix(line, suffix) {
			n++
		}
	}
	return n
}

// Readlink reads a link without following it.
func (p SystemProber) Readlink(_ context.Context, path string) (string, bool, error) {
	info, err := os.Lstat(p.Root + path)
	if errors.Is(err, fs.ErrNotExist) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	if info.Mode()&fs.ModeSymlink == 0 {
		return "", true, nil
	}
	target, err := os.Readlink(p.Root + path)
	return target, true, err
}

// DirInfo reads a folder without following a symlink.
func (p SystemProber) DirInfo(_ context.Context, path string) (DirInfo, error) {
	info, err := os.Lstat(p.Root + path)
	if errors.Is(err, fs.ErrNotExist) {
		return DirInfo{}, nil
	}
	if err != nil {
		return DirInfo{}, err
	}
	if !info.IsDir() {
		return DirInfo{}, fmt.Errorf("%s exists and isn't a folder", path)
	}
	return DirInfo{Exists: true, Mode: info.Mode().Perm(), Owner: fileOwner(info)}, nil
}

// LookupHost asks the system resolver. No such name is no addresses.
func (p SystemProber) LookupHost(ctx context.Context, domain string) ([]string, error) {
	ctx, cancel := context.WithTimeout(ctx, probeTimeout)
	defer cancel()
	addrs, err := net.DefaultResolver.LookupHost(ctx, domain)
	var dnsErr *net.DNSError
	if errors.As(err, &dnsErr) && dnsErr.IsNotFound {
		return nil, nil
	}
	return addrs, err
}

// PublicAddresses lists the interfaces' public addresses. Behind NAT
// (most home servers, some clouds) there are none.
func (p SystemProber) PublicAddresses(context.Context) ([]string, error) {
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		return nil, err
	}
	var ips []string
	for _, a := range addrs {
		if n, ok := a.(*net.IPNet); ok {
			ips = append(ips, n.IP.String())
		}
	}
	return PublicOnly(ips), nil
}

// Commands RunAsUser and Listening use.
const (
	envBin = "/usr/bin/env"
	ssBin  = "/usr/bin/ss"
)

// userCommandTimeout bounds one command run as a user: a shallow clone of
// a big repository over a slow link, at most.
const userCommandTimeout = 3 * time.Minute

// userPath is the PATH a user's command starts with; nvm adds its own.
const userPath = "PATH=/usr/local/bin:/usr/bin:/bin"

// RunAsUser runs argv as name through runuser, with only HOME, USER,
// LOGNAME, PATH, LANG and env set.
func (p SystemProber) RunAsUser(ctx context.Context, name string, env []string, argv []string, stdin []byte) ([]byte, error) {
	if len(argv) == 0 || !filepath.IsAbs(argv[0]) {
		return nil, execx.ErrNotAbsolute
	}
	info, err := p.User(ctx, name)
	if err != nil {
		return nil, err
	}
	if !info.Exists || info.System {
		return nil, fmt.Errorf("%s isn't a person's account", name)
	}
	args := []string{"-u", name, "--", envBin, "-i",
		"HOME=" + info.Home, "USER=" + name, "LOGNAME=" + name, userPath, "LANG=C.UTF-8"}
	args = append(append(args, env...), argv...)
	res, err := execx.Run(ctx, execx.Cmd{Path: runuserBin, Args: args, Dir: "/", Timeout: userCommandTimeout,
		MaxOutput: maxProbeOutput, Stdin: stdin})
	if err != nil {
		return nil, fmt.Errorf("%s: %w", filepath.Base(argv[0]), err)
	}
	if res.ExitCode != 0 {
		return res.Stdout, &CommandError{Command: filepath.Base(argv[0]), Code: res.ExitCode,
			Output: strings.TrimSpace(string(res.Stderr) + "\n" + string(res.Stdout))}
	}
	return res.Stdout, nil
}

// Listening asks ss for every listening TCP socket and its program.
func (p SystemProber) Listening(ctx context.Context) ([]ListeningPort, error) {
	out, err := p.run(ctx, ssBin, "-Hltnp")
	if err != nil {
		return nil, err
	}
	return ParseSS(out), nil
}

// ssPIDPattern finds each "pid=123" in ss's users:((...)) list.
var ssPIDPattern = regexp.MustCompile(`pid=(\d+)`)

// ssPIDs are the processes holding a socket: several for a PM2 cluster or
// a server that forks workers.
func ssPIDs(line string) []int {
	var pids []int
	for _, m := range ssPIDPattern.FindAllStringSubmatch(line, -1) {
		if n, err := strconv.Atoi(m[1]); err == nil {
			pids = append(pids, n)
		}
	}
	return pids
}

// ParseSS reads `ss -Hltnp`: "LISTEN 0 511 0.0.0.0:80 0.0.0.0:* users:(("nginx",pid=1,fd=6))".
func ParseSS(out []byte) []ListeningPort {
	var ports []ListeningPort
	seen := map[string]bool{}
	for _, line := range strings.Split(string(out), "\n") {
		f := strings.Fields(line)
		if len(f) < 4 {
			continue
		}
		local := f[3]
		i := strings.LastIndex(local, ":")
		if i < 0 {
			continue
		}
		port, err := strconv.Atoi(local[i+1:])
		if err != nil {
			continue
		}
		addr := strings.Trim(local[:i], "[]")
		if j := strings.Index(addr, "%"); j >= 0 {
			addr = addr[:j] // 127.0.0.53%lo
		}
		program := ""
		if k := strings.Index(line, `(("`); k >= 0 {
			rest := line[k+3:]
			if end := strings.Index(rest, `"`); end >= 0 {
				program = rest[:end]
			}
		}
		key := addr + ":" + strconv.Itoa(port)
		if seen[key] {
			continue
		}
		seen[key] = true
		ports = append(ports, ListeningPort{Port: port, Address: addr, Program: program, PIDs: ssPIDs(line)})
	}
	sort.Slice(ports, func(a, b int) bool {
		if ports[a].Port != ports[b].Port {
			return ports[a].Port < ports[b].Port
		}
		return ports[a].Address < ports[b].Address
	})
	return ports
}
