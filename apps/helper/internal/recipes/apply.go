package recipes

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"path"
	"slices"
	"strconv"
	"strings"
)

// Executor makes changes to the machine. Apply only goes through it, so the
// tests can run every step and its undo against a fake.
type Executor interface {
	// Run runs a command that changes the system, streaming its output.
	// argv[0] is an absolute path.
	Run(ctx context.Context, argv []string, out io.Writer) error
	// RunInput is Run with a standard input (a password for chpasswd).
	// The input is never written to out.
	RunInput(ctx context.Context, argv []string, stdin []byte, out io.Writer) error
	// WriteFile replaces path atomically with content and mode.
	WriteFile(path string, content []byte, mode fs.FileMode) error
	// RemoveFile deletes path; a missing file is not an error.
	RemoveFile(path string) error
	// Backup saves a copy of an existing file before it is replaced and
	// returns where it went.
	Backup(path string, content []byte, mode fs.FileMode) (string, error)
	// MakeDir creates a directory (not its parents) owned by owner ("" for
	// root). An existing directory is fine; a symlink is refused, so a
	// user can't point the panel at another folder.
	MakeDir(path string, mode fs.FileMode, owner string) error
	// Chown gives a file to owner and owner's login group, without
	// following a symlink.
	Chown(path, owner string) error
	// RunAs runs argv as user (a person's or a service's account, never
	// root) in their home folder, with stdin if it isn't nil. For tools
	// that live in that user's home (nvm, npm, PM2) and for psql as
	// postgres: root never runs code a user can edit.
	RunAs(ctx context.Context, user string, argv []string, stdin []byte, out io.Writer) error
	// Download fetches url into the job's own folder, refusing anything
	// bigger than size or whose sha256 differs, and returns its path.
	Download(ctx context.Context, url, sha256 string, size int64, out io.Writer) (string, error)
	// JobDir is the job's own root-only folder (backups, downloads).
	JobDir() (string, error)
	// Symlink makes path a link to target; an existing path is an error.
	Symlink(target, path string) error
	// Chmod sets a folder's mode; a symlink is refused, not followed.
	Chmod(path string, mode fs.FileMode) error
	// HTTPStatus fetches url once (no redirects followed) and returns the
	// status code. A connectTo address replaces the URL's DNS answer; the
	// certificate is still checked for the URL's name unless insecure.
	HTTPStatus(ctx context.Context, url, connectTo string, insecure bool) (int, error)
}

// Undo reverses one applied change. It is recorded in the change journal
// before anything else happens, so a failure can always be rolled back.
type Undo struct {
	Kind     string      `json:"kind"`
	Summary  string      `json:"summary"`
	Packages []string    `json:"packages,omitempty"`
	Path     string      `json:"path,omitempty"`
	Backup   string      `json:"backup,omitempty"`
	Previous *string     `json:"previous,omitempty"`
	Mode     fs.FileMode `json:"mode,omitempty"`
	Timezone string      `json:"timezone,omitempty"`
	Unit     string      `json:"unit,omitempty"`
	User     string      `json:"user,omitempty"`
	Groups   []string    `json:"groups,omitempty"`
	Rule     string      `json:"rule,omitempty"`
	Hostname string      `json:"hostname,omitempty"`
	// Settings are kernel settings to put back (sysctl.restore).
	Settings map[string]string `json:"settings,omitempty"`
	// Target is what a removed link pointed at (symlink.create).
	Target string `json:"target,omitempty"`
	// App is the app to put back (app.restore, app.start).
	App *AppChange `json:"app,omitempty"`
}

// The undo kinds. They are the reverse operations of the step kinds and are
// not available to recipes.
const (
	undoAptRemove      = "apt.remove"
	undoAptInstall     = "apt.install"
	undoTimezoneSet    = "timezone.set"
	undoFileRestore    = "file.restore"
	undoFileRemove     = "file.remove"
	undoServiceDisable = "service.disable"
	undoServiceReload  = "service.reload"
	undoServiceRestart = "service.restart"
	undoUserDelete     = "user.delete"
	undoGroupsRemove   = "user.groups-remove"
	undoFirewallDelete = "firewall.delete"
	undoFirewallRule   = "firewall.rule"
	undoFirewallOff    = "firewall.disable"
	undoSwapRemove     = "swap.remove"
	undoHostnameSet    = "hostname.set"
	undoNone           = "none"
)

// IsDeferred reports undos that must run after every other undo of the
// same rollback: a reload has to see the restored settings files.
func (u Undo) IsDeferred() bool {
	return u.Kind == undoServiceReload || u.Kind == undoServiceRestart || u.Kind == undoSSHSocketRestart || u.Kind == undoServiceReconfigure
}

// Commands, by absolute path: no PATH lookup for root.
const (
	aptGet      = "/usr/bin/apt-get"
	timedatectl = "/usr/bin/timedatectl"
	systemctl   = "/usr/bin/systemctl"
	hostnamectl = "/usr/bin/hostnamectl"
	useradd     = "/usr/sbin/useradd"
	userdel     = "/usr/sbin/userdel"
	usermod     = "/usr/sbin/usermod"
	chpasswd    = "/usr/sbin/chpasswd" // #nosec G101 -- a command path, not a credential
	gpasswd     = "/usr/bin/gpasswd"   // #nosec G101 -- a command path, not a credential
	installBin  = "/usr/bin/install"
	fallocate   = "/usr/bin/fallocate"
	mkswap      = "/usr/sbin/mkswap"
	swapon      = "/usr/sbin/swapon"
	swapoff     = "/usr/sbin/swapoff"
	rmBin       = "/usr/bin/rm"
	mvBin       = "/usr/bin/mv"
	tarBin      = "/usr/bin/tar"
)

// rebootRequired is where Debian and Ubuntu packages flag that a restart
// is needed (a new kernel or libc).
const rebootRequired = "/run/reboot-required"

// dpkgLockWait is how long apt waits for another package manager (the daily
// unattended upgrade, a person's apt in a terminal) before giving up.
const dpkgLockWait = 600

// aptArgs are the options every apt-get call takes: wait for the lock
// instead of failing at once, and keep the user's edited config files on
// upgrades (confold) without asking, since nobody can answer a prompt.
// neverPhased leaves out Ubuntu's phased updates (a new version rolled out
// to a share of machines at a time) from both the upgrade and the check
// after it. Which machines get a phased update depends on /etc/machine-id;
// in a container without one apt decides afresh on every run, so the check
// saw updates the upgrade had skipped and failed the job. Waiting for the
// rollout to finish is also the safer choice on a production server. Debian's
// apt has no phasing and ignores the option.
const neverPhased = "APT::Get::Never-Include-Phased-Updates=true"

func aptArgs(action string, extra ...string) []string {
	args := []string{
		aptGet, "-q", "-y",
		"-o", "DPkg::Lock::Timeout=" + strconv.Itoa(dpkgLockWait),
		"-o", "Dpkg::Options::=--force-confdef",
		"-o", "Dpkg::Options::=--force-confold",
		action,
	}
	return append(args, extra...)
}

// Applier runs a plan's changes. It refreshes the package lists once, before
// the first install, so a fresh server's empty lists don't fail the job.
type Applier struct {
	Exec         Executor
	Probe        Prober
	listsUpdated bool
}

func (a *Applier) updateLists(ctx context.Context, out io.Writer) error {
	if a.listsUpdated {
		return nil
	}
	if err := a.Exec.Run(ctx, aptArgs("update"), out); err != nil {
		return fmt.Errorf("apt-get update: %w", err)
	}
	a.listsUpdated = true
	return nil
}

// Apply makes one change and returns how to undo it. The undo is returned
// even when the change fails part-way, so the half-done part is undone too.
func (a *Applier) Apply(ctx context.Context, c Change, out io.Writer) (Undo, error) {
	switch c.Kind {
	case StepAptInstall:
		if err := a.updateLists(ctx, out); err != nil {
			return Undo{}, err
		}
		undo := Undo{Kind: undoAptRemove, Packages: c.Packages, Summary: "Remove the packages this job installed"}
		args := append([]string{}, c.Packages...)
		return undo, a.Exec.Run(ctx, aptArgs("install", args...), out)

	case StepGitConfig:
		return a.applyGitConfig(ctx, c, out)
	case StepUserFile:
		return a.writeFile(ctx, c, c.Owner, out)
	case StepNvimInstall:
		return a.applyNvim(ctx, c, out)
	case StepNvimStarter:
		return a.applyNvimStarter(ctx, c, out)

	case StepAptRemove:
		undo := Undo{Kind: undoAptInstall, Packages: c.Packages, Summary: "Install " + strings.Join(c.Packages, ", ") + " again"}
		// remove, not purge: config files the person edited stay, so an
		// undo brings the tool back as it was.
		return undo, a.Exec.Run(ctx, aptArgs("remove", c.Packages...), out)

	case StepAptUpgrade:
		undo := Undo{Kind: undoNone, Summary: "Package upgrades can't be undone"}
		// Always refresh: the plan's list may be days old.
		a.listsUpdated = false
		if err := a.updateLists(ctx, out); err != nil {
			return undo, err
		}
		if err := a.Exec.Run(ctx, aptArgs("upgrade", "-o", neverPhased), out); err != nil {
			return undo, err
		}
		if _, _, exists, _ := a.Probe.ReadFile(ctx, rebootRequired); exists {
			_, _ = fmt.Fprintln(out, "The server needs a restart to finish this upgrade (a new kernel or system library). Restart it when it suits you.")
		}
		return undo, nil

	case StepTimezoneSet:
		undo := Undo{Kind: undoNone, Summary: "The previous time zone was unknown, so it can't be restored"}
		if c.FromTimezone != "" {
			undo = Undo{Kind: undoTimezoneSet, Timezone: c.FromTimezone, Summary: "Set the time zone back to " + c.FromTimezone}
		}
		return undo, a.Exec.Run(ctx, []string{timedatectl, "set-timezone", c.Timezone}, out)

	case StepFileWrite:
		return a.writeFile(ctx, c, c.Owner, out)

	case StepSSHKey:
		if err := a.Exec.MakeDir(path.Dir(c.Path), 0o700, c.User); err != nil {
			return Undo{}, err
		}
		return a.writeFile(ctx, c, c.User, out)

	case StepGoInstall:
		return a.applyGo(ctx, c, out)
	case StepNvmInstall:
		return a.applyNvm(c)
	case StepNodeInstall:
		return a.applyNode(ctx, c, out)
	case StepPM2Install:
		return a.applyPM2(ctx, c, out)
	case StepPostgresDatabase, StepMariaDBDatabase, StepMySQLDatabase:
		return a.applyDatabase(ctx, c, out)
	case StepSSHSocketRestart:
		undo := Undo{Kind: undoSSHSocketRestart, Unit: c.Unit, Summary: "Restart ssh.socket with the restored settings"}
		return undo, a.restartSSHSocket(ctx, out)

	case StepServiceEnable:
		undo := Undo{Kind: undoServiceDisable, Unit: c.Unit, Summary: "Stop " + c.Unit + " and don't start it at boot"}
		return undo, a.Exec.Run(ctx, []string{systemctl, "enable", "--now", c.Unit}, out)

	case StepServiceReload, StepServiceRestart:
		undo := Undo{Kind: undoServiceReload, Unit: c.Unit, Summary: "Reload " + c.Unit + " with the restored settings"}
		if c.Kind == StepServiceRestart {
			undo = Undo{Kind: undoServiceRestart, Unit: c.Unit, Summary: "Restart " + c.Unit + " with the restored settings"}
		}
		return undo, a.reload(ctx, undo, out)

	case StepHostnameSet:
		undo := Undo{Kind: undoNone, Summary: "The previous host name was unknown"}
		if c.FromHostname != "" {
			undo = Undo{Kind: undoHostnameSet, Hostname: c.FromHostname, Summary: "Set the host name back to " + c.FromHostname}
		}
		return undo, a.Exec.Run(ctx, []string{hostnamectl, "set-hostname", c.Hostname}, out)

	case StepSwapFile:
		undo := Undo{Kind: undoSwapRemove, Path: c.Path, Summary: "Turn off and delete " + c.Path}
		for _, argv := range [][]string{
			// Created empty with 0600 first: a swap file others can read
			// leaks memory contents.
			{installBin, "-m", "0600", "/dev/null", c.Path},
			{fallocate, "-l", strconv.Itoa(c.SizeMiB) + "MiB", c.Path},
			{mkswap, c.Path},
			{swapon, c.Path},
		} {
			if err := a.Exec.Run(ctx, argv, out); err != nil {
				return undo, err
			}
		}
		return undo, nil

	case StepUserCreate:
		undo := Undo{Kind: undoUserDelete, User: c.User, Summary: "Delete the user " + c.User + " and their home folder"}
		argv := []string{useradd, "--create-home", "--shell", "/bin/bash"}
		if len(c.Groups) > 0 {
			argv = append(argv, "--groups", strings.Join(c.Groups, ","))
		}
		if err := a.Exec.Run(ctx, append(argv, "--", c.User), out); err != nil {
			return undo, err
		}
		_, _ = fmt.Fprintln(out, "Setting the password")
		return undo, a.Exec.RunInput(ctx, []string{chpasswd}, []byte(c.User+":"+c.Secret+"\n"), out)

	case StepUserGroups:
		undo := Undo{Kind: undoGroupsRemove, User: c.User, Groups: c.Groups,
			Summary: "Take " + c.User + " out of " + strings.Join(c.Groups, ", ")}
		return undo, a.Exec.Run(ctx, []string{usermod, "--append", "--groups", strings.Join(c.Groups, ","), "--", c.User}, out)

	case StepFirewallAllow, StepFirewallLimit:
		action, port, _ := strings.Cut(c.Rule, " ")
		undo := Undo{Kind: undoFirewallDelete, Rule: c.Rule, Summary: "Remove the firewall rule " + c.Rule}
		if c.FromRule != "" {
			undo = Undo{Kind: undoFirewallRule, Rule: c.FromRule + " " + port, Summary: "Put back the firewall rule " + c.FromRule + " " + port}
		}
		return undo, a.Exec.Run(ctx, []string{ufwBin, action, port}, out)

	case StepFirewallEnable:
		if err := a.lockoutGuard(ctx); err != nil {
			return Undo{}, err
		}
		undo := Undo{Kind: undoFirewallOff, Summary: "Turn the firewall off"}
		return undo, a.Exec.Run(ctx, []string{ufwBin, "--force", "enable"}, out)
	}
	if undo, ok, err := a.applyApp(ctx, c, out); ok {
		return undo, err
	}
	if undo, ok, err := a.applyMore(ctx, c, out); ok {
		return undo, err
	}
	if undo, ok, err := a.applyTerminal(ctx, c, out); ok {
		return undo, err
	}
	if undo, ok, err := a.applyDatabaseEngine(ctx, c, out); ok {
		return undo, err
	}
	if undo, ok, err := a.applyVendorEngine(ctx, c, out); ok {
		return undo, err
	}
	if undo, ok, err := a.applySSHAccess(ctx, c, out); ok {
		return undo, err
	}
	return Undo{}, fmt.Errorf("no executor for %q", c.Kind)
}

// writeFile backs the current file up, records how to undo, and writes the
// new content. owner "" keeps it root's.
func (a *Applier) writeFile(ctx context.Context, c Change, owner string, out io.Writer) (Undo, error) {
	mode, err := parseMode(c.Mode)
	if err != nil {
		return Undo{}, err
	}
	if c.MakeDir {
		if err := a.Exec.MakeDir(path.Dir(c.Path), 0o755, owner); err != nil {
			return Undo{}, err
		}
	}
	current, currentMode, exists, err := a.Probe.ReadFile(ctx, c.Path)
	if err != nil {
		return Undo{}, err
	}
	undo := Undo{Kind: undoFileRemove, Path: c.Path, Summary: "Remove " + c.Path}
	if exists {
		backup, err := a.Exec.Backup(c.Path, current, currentMode)
		if err != nil {
			return Undo{}, fmt.Errorf("back up %s: %w", c.Path, err)
		}
		prev := string(current)
		undo = Undo{
			Kind: undoFileRestore, Path: c.Path, Backup: backup, Previous: &prev, Mode: currentMode,
			User: owner, Summary: "Restore the previous " + c.Path,
		}
	}
	_, _ = fmt.Fprintf(out, "Writing %s (%s)\n", c.Path, c.Mode)
	if err := a.Exec.WriteFile(c.Path, []byte(c.Content), mode); err != nil {
		return undo, err
	}
	// New apt sources or keys: the next install must fetch the lists again.
	if strings.HasPrefix(c.Path, "/etc/apt/") {
		a.listsUpdated = false
	}
	if owner != "" {
		return undo, a.Exec.Chown(c.Path, owner)
	}
	return undo, nil
}

// reload checks ssh's settings before reloading it: a broken sshd config
// reloaded would refuse every new SSH login. try-* leaves a stopped
// service stopped.
func (a *Applier) reload(ctx context.Context, u Undo, out io.Writer) error {
	if u.Unit == sshUnit {
		if err := a.checkSSHConfig(ctx, out); err != nil {
			return err
		}
	}
	// A reload with a broken config keeps the old one running, but a later
	// restart (a reboot) would leave every site down: refuse it now.
	if u.Unit == nginxUnit {
		if err := a.Exec.Run(ctx, []string{nginxBin, "-t"}, out); err != nil {
			return fmt.Errorf("nginx -t rejected the configuration: %w", err)
		}
	}
	verb := "try-reload-or-restart"
	if u.Kind == undoServiceRestart {
		verb = "try-restart"
	}
	return a.Exec.Run(ctx, []string{systemctl, verb, u.Unit}, out)
}

// lockoutGuard refuses to turn the firewall on unless SSH and the panel
// itself are let in: enabling UFW without them cuts the person off at once.
func (a *Applier) lockoutGuard(ctx context.Context) error {
	fw, err := a.Probe.Firewall(ctx)
	if err != nil {
		return err
	}
	ssh, err := a.Probe.SSHPorts(ctx)
	if err != nil {
		return err
	}
	for _, p := range append(ssh, a.Probe.PanelPort()) {
		port := strconv.Itoa(p) + "/tcp"
		if r := ruleFor(fw.Rules, port); r != "allow" && r != "limit" {
			return fmt.Errorf("refusing to turn the firewall on: %s isn't allowed, and you would be locked out", port)
		}
	}
	return nil
}

// Revert runs one undo.
func (a *Applier) Revert(ctx context.Context, u Undo, out io.Writer) error {
	switch u.Kind {
	case undoAptRemove:
		// Only what is installed now: after a failed install some or all
		// of the packages never arrived, and apt refuses unknown names.
		installed, err := a.Probe.InstalledPackages(ctx)
		if err != nil {
			return err
		}
		var present []string
		for _, p := range u.Packages {
			if installed[p] {
				present = append(present, p)
			}
		}
		if len(present) == 0 {
			_, _ = fmt.Fprintln(out, "Nothing to remove: none of the packages got installed")
			return nil
		}
		// apt also removes whatever depends on a removed package. If that
		// is more than this job installed, stop: those belong to someone else.
		removes, err := a.Probe.SimulateRemove(ctx, present)
		if err != nil {
			return err
		}
		// Cloned: DeleteFunc reuses the array, which may be present's own.
		if extra := slices.DeleteFunc(slices.Clone(removes), func(p string) bool { return slices.Contains(present, p) }); len(extra) > 0 {
			return fmt.Errorf("removing %s would also remove %s, which other software uses; left installed",
				strings.Join(present, ", "), strings.Join(extra, ", "))
		}
		// remove, not purge: config files the person may have edited stay.
		// No autoremove either: it would also take packages other software
		// left behind, which this job doesn't own.
		return a.Exec.Run(ctx, aptArgs("remove", present...), out)
	case undoGitConfig:
		return a.revertGitConfig(ctx, u, out)
	case undoNvimRemove:
		return a.revertNvim(ctx, u, out)
	case undoNvimStarter:
		return a.revertNvimStarter(ctx, u, out)
	case undoAptInstall:
		if err := a.updateLists(ctx, out); err != nil {
			return err
		}
		return a.Exec.Run(ctx, aptArgs("install", u.Packages...), out)
	case undoTimezoneSet:
		return a.Exec.Run(ctx, []string{timedatectl, "set-timezone", u.Timezone}, out)
	case undoFileRestore:
		if u.Previous == nil {
			return errors.New("no saved content to restore")
		}
		if err := a.Exec.WriteFile(u.Path, []byte(*u.Previous), u.Mode); err != nil {
			return err
		}
		if u.User != "" {
			return a.Exec.Chown(u.Path, u.User)
		}
		return nil
	case undoFileRemove:
		return a.Exec.RemoveFile(u.Path)
	case undoServiceDisable:
		return a.Exec.Run(ctx, []string{systemctl, "disable", "--now", u.Unit}, out)
	case undoServiceReload, undoServiceRestart:
		// Reloads run last, after the packages are removed: a service whose
		// package went has nothing left to restart.
		exists, err := a.Probe.UnitExists(ctx, u.Unit)
		if err != nil {
			return err
		}
		if !exists {
			_, _ = fmt.Fprintf(out, "Nothing to restart: %s is no longer installed\n", u.Unit)
			return nil
		}
		return a.reload(ctx, u, out)
	case undoHostnameSet:
		return a.Exec.Run(ctx, []string{hostnamectl, "set-hostname", u.Hostname}, out)
	case undoUserDelete:
		info, err := a.Probe.User(ctx, u.User)
		if err != nil {
			return err
		}
		if !info.Exists {
			_, _ = fmt.Fprintln(out, "Nothing to delete: the user was never created")
			return nil
		}
		return a.Exec.Run(ctx, []string{userdel, "--remove", "--", u.User}, out)
	case undoGroupsRemove:
		// Only groups the user is in now: the step may have failed before
		// adding any (a group that didn't exist), and then there is nothing
		// to take back.
		info, err := a.Probe.User(ctx, u.User)
		if err != nil {
			return err
		}
		for _, g := range u.Groups {
			if !slices.Contains(info.Groups, g) {
				_, _ = fmt.Fprintf(out, "%s isn't in %s: nothing to take back\n", u.User, g)
				continue
			}
			if err := a.Exec.Run(ctx, []string{gpasswd, "--delete", u.User, g}, out); err != nil {
				return err
			}
		}
		return nil
	case undoFirewallDelete:
		action, port, _ := strings.Cut(u.Rule, " ")
		return a.Exec.Run(ctx, []string{ufwBin, "delete", action, port}, out)
	case undoFirewallRule:
		action, port, _ := strings.Cut(u.Rule, " ")
		return a.Exec.Run(ctx, []string{ufwBin, action, port}, out)
	case undoFirewallOff:
		return a.Exec.Run(ctx, []string{ufwBin, "disable"}, out)
	case undoSwapRemove:
		st, err := a.Probe.Swap(ctx)
		if err != nil {
			return err
		}
		if _, active := st.Files[u.Path]; active {
			if err := a.Exec.Run(ctx, []string{swapoff, u.Path}, out); err != nil {
				return err
			}
		}
		return a.Exec.RemoveFile(u.Path)
	case undoNvmRemove, undoNodeRemove, undoPM2Remove:
		return a.revertNode(ctx, u, out)
	case undoGoRemove:
		return a.revertGo(ctx, u, out)
	case undoSSHSocketRestart:
		return a.restartSSHSocket(ctx, out)
	case undoNone:
		return nil
	}
	if ok, err := a.revertApp(ctx, u, out); ok {
		return err
	}
	if ok, err := a.revertMore(ctx, u, out); ok {
		return err
	}
	if ok, err := a.revertDatabaseEngine(ctx, u, out); ok {
		return err
	}
	if ok, err := a.revertVendorEngine(ctx, u, out); ok {
		return err
	}
	if ok, err := a.revertTerminal(ctx, u, out); ok {
		return err
	}
	return fmt.Errorf("unknown undo %q", u.Kind)
}

func parseMode(s string) (fs.FileMode, error) {
	n, err := strconv.ParseUint(s, 8, 32)
	if err != nil || n > 0o777 {
		return 0, fmt.Errorf("bad file mode %q", s)
	}
	return fs.FileMode(n), nil
}
