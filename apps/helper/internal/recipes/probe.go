package recipes

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"strings"
	"time"

	"panel/helper/internal/execx"
)

// Prober reads the machine's current state for the planner. Every method is
// read-only; the planner never changes anything.
type Prober interface {
	// InstalledPackages returns the names of fully installed packages.
	InstalledPackages(ctx context.Context) (map[string]bool, error)
	// Timezone returns the system time zone, like "Africa/Lagos".
	Timezone(ctx context.Context) (string, error)
	// ReadFile returns a file's content and permission bits; exists is
	// false (with no error) when there is no file.
	ReadFile(ctx context.Context, path string) (content []byte, mode fs.FileMode, exists bool, err error)
	// UnitEnabled reports whether a systemd unit starts at boot.
	UnitEnabled(ctx context.Context, unit string) (bool, error)
	// UnitExists reports whether systemd knows the unit at all (its
	// package may have been removed).
	UnitExists(ctx context.Context, unit string) (bool, error)
	// SimulateRemove returns every package `apt-get remove` of these
	// would take away, dependents included.
	SimulateRemove(ctx context.Context, packages []string) ([]string, error)
	// Upgradable returns what `apt-get upgrade` would upgrade now, and how
	// old the package lists are.
	Upgradable(ctx context.Context) (packages []string, listsAge time.Duration, err error)
	// User looks a local account up; Exists is false if there is none.
	User(ctx context.Context, name string) (UserInfo, error)
	// AdminUsers lists the non-root members of the admin groups.
	AdminUsers(ctx context.Context) ([]string, error)
	// SSHKeyLogins lists which of users logged in over SSH with a key
	// recently. It may stop at the first one found.
	SSHKeyLogins(ctx context.Context, users []string) ([]string, error)
	// SSHPorts lists the ports sshd listens on (none if it isn't installed).
	SSHPorts(ctx context.Context) ([]int, error)
	// PanelPort is the port the panel itself is served on.
	PanelPort() int
	// Firewall reads UFW's state.
	Firewall(ctx context.Context) (FirewallState, error)
	// Swap reads active swap, memory and free disk space.
	Swap(ctx context.Context) (SwapState, error)
	// Hostname is the static host name.
	Hostname(ctx context.Context) (string, error)
	// OS reads /etc/os-release.
	OS(ctx context.Context) (OSRelease, error)
	// AptSourcesMentioning lists files in /etc/apt that mention host.
	AptSourcesMentioning(ctx context.Context, host string) ([]string, error)
	// DirExists reports whether a directory exists (not a symlink).
	DirExists(ctx context.Context, path string) (bool, error)
	// RunningContainers counts Docker's running containers; 0 without Docker.
	RunningContainers(ctx context.Context) (int, error)
	// FileSHA256 hashes a regular file of any size up to maxHashedFile;
	// exists is false when there is none.
	FileSHA256(ctx context.Context, path string) (sum string, exists bool, err error)
	// ListDir names a directory's entries; none if it is missing.
	ListDir(ctx context.Context, path string) ([]string, error)
	// DatabaseHas reports whether engine ("postgres", "mariadb") has a
	// database or an account (kind "database", "user") of that name.
	DatabaseHas(ctx context.Context, engine, kind, name string) (bool, error)
	// SSHConnectionsOnPort counts SSH connections made to this server's
	// port in the last 7 days (logged at LogLevel VERBOSE).
	SSHConnectionsOnPort(ctx context.Context, port int) (int, error)
	// Readlink reads a symlink; exists is true (and target "") for a
	// path that is something else.
	Readlink(ctx context.Context, path string) (target string, exists bool, err error)
	// DirInfo reads a folder's mode and owner; a non-folder is an error.
	DirInfo(ctx context.Context, path string) (DirInfo, error)
	// LookupHost resolves a domain's addresses; none if it has no record.
	LookupHost(ctx context.Context, domain string) ([]string, error)
	// PublicAddresses are this server's internet-facing addresses.
	PublicAddresses(ctx context.Context) ([]string, error)
	// RunAsUser runs a command as a person's account, in a clean
	// environment plus env, and returns what it printed. For reads that
	// must not run as root because the account controls their input: git
	// in a repository (its config can run commands), pm2 and docker
	// compose for that account's apps. A failure is a *CommandError.
	RunAsUser(ctx context.Context, user string, env []string, argv []string, stdin []byte) ([]byte, error)
	// Listening lists the TCP ports something listens on, with the program.
	Listening(ctx context.Context) ([]ListeningPort, error)
	// Processes lists every running process (from /proc), for finding
	// apps started outside the panel.
	Processes(ctx context.Context) ([]ProcessInfo, error)
	// Containers lists Docker's containers, running or not; none without
	// Docker.
	Containers(ctx context.Context) ([]ContainerInfo, error)
	// AppFolderInfo reads what marks a folder as an app's: which known
	// files it has, and its Git branch and remote.
	AppFolderInfo(ctx context.Context, dir string) (AppFolder, error)
	// People lists the accounts that belong to people (UID 1000 to
	// 59999, not root or a service), sorted, admins marked.
	People(ctx context.Context) ([]Person, error)
	// PasswordUsable reports whether an account has a password PAM can
	// log in with (passwd -S shows P).
	PasswordUsable(ctx context.Context, user string) (bool, error)
	// SSHEffective is sshd's settings in force: `sshd -T`, or for one
	// account `sshd -T -C user=<user>,...`, which applies Match blocks.
	SSHEffective(ctx context.Context, user string) (SSHSettings, error)
	// KeyLoginsOf lists an account's SSH key logins since a time (zero: as
	// far back as the journal goes), with the key's fingerprint.
	KeyLoginsOf(ctx context.Context, user string, since time.Time) ([]KeyLogin, error)
	// PanelAddedKeys lists the keys (type and body) the panel added to an
	// account's authorized_keys, from the change journal.
	PanelAddedKeys(ctx context.Context, user string) ([]string, error)
}

// ListeningPort is one listening TCP socket.
// Person is an account a person logs in with.
type Person struct {
	Name  string
	Admin bool
}

type ListeningPort struct {
	Port    int    `json:"port"`
	Address string `json:"address"` // "0.0.0.0", "127.0.0.1", "::", ...
	Program string `json:"program"` // "" when ss didn't say
	// PIDs hold the socket, to tell which app a port belongs to.
	PIDs []int `json:"-"`
}

// CommandError is a command that ran and failed, with what it printed, so
// the caller can explain the failure (git's "Permission denied").
type CommandError struct {
	Command string
	Code    int
	Output  string
}

func (e *CommandError) Error() string {
	if line := lastLine([]byte(e.Output)); line != "" {
		return fmt.Sprintf("%s exited with code %d: %s", e.Command, e.Code, line)
	}
	return fmt.Sprintf("%s exited with code %d", e.Command, e.Code)
}

// UserInfo is one local account.
type UserInfo struct {
	Exists bool
	Home   string
	Groups []string
	// System is root or a service account (uid outside Debian's range for
	// people, 1000-59999). Recipes never give those a login or sudo.
	System bool
}

// Debian's uid range for people (adduser.conf FIRST_UID, and 60000 where
// the reserved system range starts again).
const (
	firstPersonUID = 1000
	lastPersonUID  = 59999
)

// FirewallState is what UFW reports.
type FirewallState struct {
	Installed bool
	Active    bool
	// Rules are the added rules as UFW prints them: "allow 22/tcp".
	Rules []string
}

// SwapState is the machine's swap and room for more.
type SwapState struct {
	TotalBytes int64
	// Files are active swap files and partitions by path.
	Files map[string]int64
	// FreeBytes is the free space on the root filesystem.
	FreeBytes int64
	// MemBytes is the machine's memory (MemTotal), for sizing swap.
	MemBytes int64
}

// OSRelease names the distribution.
type OSRelease struct {
	ID       string // debian, ubuntu
	Codename string // bookworm, noble
	Pretty   string
}

// probeTimeout bounds each read; dpkg-query on a big system takes well under
// a second, so anything near this means the box is in trouble.
const probeTimeout = 15 * time.Second

// SystemProber reads the real machine. Root is prepended to file paths so
// tests can point it at a fake tree.
type SystemProber struct {
	Root string
	// PanelPortNumber is the panel's own port, from the config file.
	PanelPortNumber int
	// PanelBase is the panel's base path (/p-7f3a9c), from the config file.
	PanelBase string
	// AdminGroups are the groups whose members are admins.
	AdminGroups []string
	// AddedKeys lists the SSH keys the panel added to an account (from
	// the change journal), for PanelAddedKeys.
	AddedKeys func(user string) ([]string, error)
}

// InstalledPackages asks dpkg. "install ok installed" is the only status
// that means the package is usable; half-installed or config-files-only
// packages count as missing, so the plan reinstalls them.
func (p SystemProber) InstalledPackages(ctx context.Context) (map[string]bool, error) {
	res, err := execx.Run(ctx, execx.Cmd{
		Path:    "/usr/bin/dpkg-query",
		Args:    []string{"--show", "--showformat=${Package} ${Status}\n"},
		Timeout: probeTimeout,
		// Big desktops have ~3,000 packages at ~40 bytes a line.
		MaxOutput: 4 << 20,
	})
	if err != nil {
		return nil, fmt.Errorf("dpkg-query: %w", err)
	}
	if res.ExitCode != 0 || res.Truncated {
		return nil, fmt.Errorf("dpkg-query exited %d: %s", res.ExitCode, bytes.TrimSpace(res.Stderr))
	}
	return ParseDpkgStatus(res.Stdout), nil
}

// ParseDpkgStatus reads "<name> <want> <error> <status>" lines.
func ParseDpkgStatus(out []byte) map[string]bool {
	installed := map[string]bool{}
	sc := bufio.NewScanner(bytes.NewReader(out))
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) == 4 && f[1] == "install" && f[2] == "ok" && f[3] == "installed" {
			installed[f[0]] = true
		}
	}
	return installed
}

// Timezone follows the /etc/localtime link, which is what timedatectl
// itself reads. A copied (not linked) file gives "", which never matches a
// zone, so the plan offers to set it properly.
func (p SystemProber) Timezone(_ context.Context) (string, error) {
	target, err := os.Readlink(p.Root + "/etc/localtime")
	if errors.Is(err, fs.ErrNotExist) {
		return "UTC", nil // no /etc/localtime means UTC to glibc
	}
	if err != nil {
		return "", fmt.Errorf("read /etc/localtime: %w", err)
	}
	return ZoneFromLink(target), nil
}

// ZoneFromLink turns "../usr/share/zoneinfo/Africa/Lagos" into "Africa/Lagos".
func ZoneFromLink(target string) string {
	const marker = "zoneinfo/"
	i := strings.LastIndex(target, marker)
	if i < 0 {
		return ""
	}
	zone := target[i+len(marker):]
	// Debian links some zones through posix/ or right/ subtrees.
	zone = strings.TrimPrefix(zone, "posix/")
	return zone
}

// maxManagedFile caps what the planner reads back: drop-in config files are
// a few hundred bytes, so a huge file there is not one of ours.
const maxManagedFile = 256 << 10

// ReadFile reads a file for comparison.
func (p SystemProber) ReadFile(_ context.Context, path string) ([]byte, fs.FileMode, bool, error) {
	full := p.Root + path
	info, err := os.Lstat(full)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, 0, false, nil
	}
	if err != nil {
		return nil, 0, false, err
	}
	if !info.Mode().IsRegular() {
		return nil, 0, true, fmt.Errorf("%s exists and isn't a regular file", path)
	}
	if info.Size() > maxManagedFile {
		return nil, 0, true, fmt.Errorf("%s is larger than %d KiB", path, maxManagedFile>>10)
	}
	b, err := os.ReadFile(full) // #nosec G304 -- path passed Validate's drop-in allowlist.
	if err != nil {
		return nil, 0, false, err
	}
	return b, info.Mode().Perm(), true, nil
}

// UnitExists asks systemd for the unit's load state; "not-found" means the
// unit file is gone.
func (p SystemProber) UnitExists(ctx context.Context, unit string) (bool, error) {
	res, err := execx.Run(ctx, execx.Cmd{
		Path:    "/usr/bin/systemctl",
		Args:    []string{"show", "--property=LoadState", "--value", "--", unit},
		Timeout: probeTimeout,
	})
	if err != nil {
		return false, fmt.Errorf("systemctl: %w", err)
	}
	if res.ExitCode != 0 {
		return false, fmt.Errorf("systemctl show exited %d", res.ExitCode)
	}
	return strings.TrimSpace(string(res.Stdout)) != "not-found", nil
}

// UnitEnabled runs systemctl is-enabled, which exits 0 only for units that
// start at boot (enabled, static, alias...). Its stdout names the state.
func (p SystemProber) UnitEnabled(ctx context.Context, unit string) (bool, error) {
	res, err := execx.Run(ctx, execx.Cmd{
		Path:    "/usr/bin/systemctl",
		Args:    []string{"is-enabled", "--", unit},
		Timeout: probeTimeout,
	})
	if err != nil {
		return false, fmt.Errorf("systemctl: %w", err)
	}
	state := strings.TrimSpace(string(res.Stdout))
	return res.ExitCode == 0 && (state == "enabled" || state == "enabled-runtime" || state == "alias" || state == "static"), nil
}
