package recipes

import (
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"panel/helper/internal/execx"
)

// staleLists is when package lists are old enough that "nothing to
// upgrade" can't be trusted: a fresh VPS image is often weeks behind.
const staleLists = 24 * time.Hour

// maxListedUpgrades keeps the summary readable; the job output lists all.
const maxListedUpgrades = 8

func (pl *planner) upgrade() error {
	pkgs, age, err := pl.probe.Upgradable(pl.ctx)
	if err != nil {
		return err
	}
	switch {
	case len(pkgs) > 0:
		shown := pkgs
		more := ""
		if len(shown) > maxListedUpgrades {
			more = fmt.Sprintf(" and %d more", len(shown)-maxListedUpgrades)
			shown = shown[:maxListedUpgrades]
		}
		pl.change(Change{Kind: StepAptUpgrade, Packages: pkgs, Summary: fmt.Sprintf(
			"Upgrade %d packages (%s%s)", len(pkgs), strings.Join(shown, ", "), more)})
	case age > staleLists:
		pl.change(Change{Kind: StepAptUpgrade, Summary: "Refresh the package lists and install any upgrades"})
	default:
		pl.unchanged("Every installed package is up to date")
	}
	return nil
}

// sshUnit is the OpenSSH server's unit on Debian and Ubuntu.
const sshUnit = "ssh.service"

// service plans a reload or restart. It is only needed when an earlier
// step of this plan changed something; on its own it changes nothing.
func (pl *planner) service(s Step) {
	if !pl.settingsChanged() {
		return
	}
	if s.Kind == StepServiceReload {
		pl.change(Change{Kind: s.Kind, Unit: s.Unit, Summary: "Reload " + s.Unit + " so it uses the new settings"})
		return
	}
	pl.change(Change{Kind: s.Kind, Unit: s.Unit, Summary: "Restart " + s.Unit + " so it uses the new settings"})
}

// settingsChanged reports whether an earlier change of this plan alters
// what a service runs or reads (a package, a file, a user...). Starting or
// enabling a service doesn't: it then already runs with the new settings.
func (pl *planner) settingsChanged() bool {
	return slices.ContainsFunc(pl.plan.Changes, func(c Change) bool {
		return c.Kind != StepServiceEnable && c.Kind != StepServiceReload && c.Kind != StepServiceRestart && c.Kind != StepServiceReconfigure
	})
}

func (pl *planner) hostname(s Step) error {
	want := pl.values[refName(s.Hostname)].(string)
	current, err := pl.probe.Hostname(pl.ctx)
	if err != nil {
		return err
	}
	if strings.EqualFold(current, want) {
		pl.unchanged("The host name is already " + want)
	} else {
		pl.change(Change{Kind: StepHostnameSet, Hostname: want, FromHostname: current,
			Summary: "Change the host name from " + current + " to " + want})
	}
	// sudo and other tools look the host name up; Debian maps it to
	// 127.0.1.1 in /etc/hosts, and a stale entry makes sudo print
	// "unable to resolve host" on every command.
	hosts, mode, exists, err := pl.probe.ReadFile(pl.ctx, "/etc/hosts")
	if err != nil {
		return err
	}
	if !exists {
		return nil
	}
	updated := HostsWithName(string(hosts), current, want)
	if updated != string(hosts) {
		prev := string(hosts)
		pl.change(Change{Kind: StepFileWrite, Path: "/etc/hosts", Content: updated, Previous: &prev,
			Mode: modeString(mode), Summary: "Map " + want + " to 127.0.1.1 in /etc/hosts"})
	}
	return nil
}

// HostsWithName points the 127.0.1.1 line at the new name, replacing the
// old name there, or adds the line after the localhost line.
func HostsWithName(hosts, old, want string) string {
	lines := strings.Split(hosts, "\n")
	for i, line := range lines {
		f := strings.Fields(line)
		if len(f) < 2 || f[0] != "127.0.1.1" {
			continue
		}
		short, _, _ := strings.Cut(want, ".")
		names := []string{want}
		if short != want {
			names = append(names, short)
		}
		for _, n := range f[1:] {
			if !strings.EqualFold(n, old) && !strings.EqualFold(n, strings.Split(old, ".")[0]) &&
				!slices.ContainsFunc(names, func(x string) bool { return strings.EqualFold(x, n) }) {
				names = append(names, n)
			}
		}
		next := "127.0.1.1\t" + strings.Join(names, " ")
		if strings.Join(f, " ") == strings.Join(append([]string{"127.0.1.1"}, names...), " ") {
			return hosts
		}
		lines[i] = next
		return strings.Join(lines, "\n")
	}
	for i, line := range lines {
		if f := strings.Fields(line); len(f) >= 2 && f[0] == "127.0.0.1" {
			out := append([]string{}, lines[:i+1]...)
			out = append(out, "127.0.1.1\t"+want)
			return strings.Join(append(out, lines[i+1:]...), "\n")
		}
	}
	return strings.TrimRight(hosts, "\n") + "\n127.0.1.1\t" + want + "\n"
}

// swapPath is where the panel makes its swap file, the usual place.
const swapPath = "/swapfile"

// swapEnough is how close existing swap must come to the asked size to
// count: 2 GB asked and a 1.9 GiB partition is fine.
const swapEnough = 0.9

// swapDiskReserve is free disk that must remain after the swap file, so
// making swap never fills the disk.
const swapDiskReserve = 1 << 30

// Automatic swap size (size 0): twice the memory on small servers, where
// builds (npm, Docker images, Go) run out of memory, else as much as the
// memory, within these bounds, in steps of autoSwapStep.
const (
	autoSwapSmallMem = 2 << 30
	autoSwapMinMiB   = 1024
	autoSwapMaxMiB   = 4096
	autoSwapStepMiB  = 256
)

// AutoSwapMiB sizes swap to the memory.
func AutoSwapMiB(memBytes int64) int {
	mib := int(memBytes >> 20)
	if memBytes <= autoSwapSmallMem {
		mib *= 2
	}
	mib = (mib + autoSwapStepMiB - 1) / autoSwapStepMiB * autoSwapStepMiB
	return min(max(mib, autoSwapMinMiB), autoSwapMaxMiB)
}

func (pl *planner) swap(s Step) error {
	st, err := pl.probe.Swap(pl.ctx)
	if err != nil {
		return err
	}
	mib := pl.values[refName(s.Size)].(int)
	if mib == 0 {
		mib = AutoSwapMiB(st.MemBytes)
	}
	want := int64(mib) << 20
	if float64(st.TotalBytes) >= swapEnough*float64(want) {
		pl.unchanged(fmt.Sprintf("The server already has %d MiB of swap", st.TotalBytes>>20))
		return nil
	}
	if _, active := st.Files[swapPath]; active {
		return &BlockedError{Reason: fmt.Sprintf(
			"%s is already in use as a %d MiB swap file. Resizing it isn't automated: turn it off with sudo swapoff %s and remove it first.",
			swapPath, st.Files[swapPath]>>20, swapPath)}
	}
	// A big swap file makes ReadFile refuse it, but still say it exists.
	if _, _, exists, err := pl.probe.ReadFile(pl.ctx, swapPath); exists {
		return &BlockedError{Reason: swapPath + " already exists but isn't in use. Remove it, then plan again."}
	} else if err != nil {
		return err
	}
	if st.FreeBytes < want+swapDiskReserve {
		return &BlockedError{Reason: fmt.Sprintf(
			"Not enough free disk: a %d MiB swap file needs %d MiB free, and there is %d MiB.",
			mib, (want+swapDiskReserve)>>20, st.FreeBytes>>20)}
	}
	pl.change(Change{Kind: StepSwapFile, Path: swapPath, SizeMiB: mib,
		Summary: fmt.Sprintf("Create a %d MiB swap file at %s and turn it on", mib, swapPath)})
	fstab, mode, exists, err := pl.probe.ReadFile(pl.ctx, "/etc/fstab")
	if err != nil {
		return err
	}
	if exists && FstabHasSwap(string(fstab), swapPath) {
		return nil
	}
	var prev *string
	content := swapFstabLine
	if exists {
		p := string(fstab)
		prev = &p
		content = strings.TrimRight(p, "\n") + "\n" + swapFstabLine
	} else {
		mode = 0o644
	}
	pl.change(Change{Kind: StepFileWrite, Path: "/etc/fstab", Content: content, Previous: prev, Mode: modeString(mode),
		Summary: "Turn the swap file on at every boot (/etc/fstab)"})
	return nil
}

const swapFstabLine = swapPath + " none swap sw 0 0\n"

// FstabHasSwap reports an uncommented fstab entry for path.
func FstabHasSwap(fstab, path string) bool {
	for _, line := range strings.Split(fstab, "\n") {
		f := strings.Fields(line)
		if len(f) >= 3 && !strings.HasPrefix(f[0], "#") && f[0] == path && f[2] == "swap" {
			return true
		}
	}
	return false
}

func (pl *planner) userCreate(s Step) error {
	name := pl.values[refName(s.User)].(string)
	info, err := pl.probe.User(pl.ctx, name)
	if err != nil {
		return err
	}
	if info.System {
		return systemAccount(s.User, name)
	}
	if info.Exists {
		pl.unchanged("The user " + name + " already exists")
		pl.addGroups(name, info, s.Groups)
		return nil
	}
	password := pl.values[refName(s.Password)].(string)
	if password == "" {
		return InputErrors{{Field: refName(s.Password), Message: "Enter a password for the new user"}}
	}
	summary := "Create the user " + name + " with the password you entered"
	if len(s.Groups) > 0 {
		summary += ", in the groups " + strings.Join(s.Groups, ", ")
	}
	pl.change(Change{Kind: StepUserCreate, User: name, Groups: s.Groups, Secret: password, Summary: summary})
	return nil
}

func (pl *planner) addGroups(name string, info UserInfo, groups []string) {
	var missing []string
	for _, g := range groups {
		if slices.Contains(info.Groups, g) {
			pl.unchanged(name + " is already in the " + g + " group")
		} else {
			missing = append(missing, g)
		}
	}
	if len(missing) > 0 {
		pl.change(Change{Kind: StepUserGroups, User: name, Groups: missing,
			Summary: "Add " + name + " to the groups " + strings.Join(missing, ", ")})
	}
}

// systemAccount refuses root and service accounts: giving one a login,
// sudo or an SSH key is never what a setup form means.
func systemAccount(field, name string) error {
	return InputErrors{{Field: refName(field), Message: name + " is a system account. Choose a person's account."}}
}

// createdHere reports whether an earlier change of this plan creates user.
func (pl *planner) createdHere(user string) bool {
	return slices.ContainsFunc(pl.plan.Changes, func(c Change) bool { return c.Kind == StepUserCreate && c.User == user })
}

func (pl *planner) userGroups(s Step) error {
	name := pl.values[refName(s.User)].(string)
	info, err := pl.probe.User(pl.ctx, name)
	if err != nil {
		return err
	}
	if info.System {
		return systemAccount(s.User, name)
	}
	if !info.Exists && !pl.createdHere(name) {
		return InputErrors{{Field: refName(s.User), Message: "There is no user named " + name}}
	}
	if err := pl.groupsExist(s.Groups); err != nil {
		return err
	}
	pl.addGroups(name, info, s.Groups)
	return nil
}

// groupsExist refuses to plan adding someone to a group the server doesn't
// have: usermod fails on it. Docker without sudo applied before Docker
// itself did exactly that, and then its undo failed the same way.
func (pl *planner) groupsExist(groups []string) error {
	names, known, err := existingGroups(pl.ctx, pl.probe)
	if err != nil || !known {
		return err
	}
	for _, g := range groups {
		if names[g] {
			continue
		}
		if by := groupSetUpBy[g]; by != "" {
			return &BlockedError{Reason: "There is no " + g + " group yet. Set up " + by + " first (it creates the group), then come back."}
		}
		return &BlockedError{Reason: "There is no " + g + " group on this server."}
	}
	return nil
}

func (pl *planner) sshKey(s Step) error {
	name := pl.values[refName(s.User)].(string)
	key := pl.values[refName(s.Key)].(string)
	if key == "" {
		return nil
	}
	info, err := pl.probe.User(pl.ctx, name)
	if err != nil {
		return err
	}
	if info.System {
		return systemAccount(s.User, name)
	}
	home := info.Home
	if !info.Exists {
		if !pl.createdHere(name) {
			return InputErrors{{Field: refName(s.User), Message: "There is no user named " + name}}
		}
		home = "/home/" + name // useradd --create-home's default
	}
	if home == "" || home == "/" || !strings.HasPrefix(home, "/") {
		return &BlockedError{Reason: name + " has no home folder to keep SSH keys in."}
	}
	path := strings.TrimRight(home, "/") + "/.ssh/authorized_keys"
	current, _, exists, err := pl.probe.ReadFile(pl.ctx, path)
	if err != nil {
		return err
	}
	id := sshKeyID(key)
	for _, line := range strings.Split(string(current), "\n") {
		if sshKeyID(line) == id {
			pl.unchanged("This key can already log in as " + name)
			return nil
		}
	}
	content := key + "\n"
	var prev *string
	if exists {
		p := string(current)
		prev = &p
		if p != "" {
			content = strings.TrimRight(p, "\n") + "\n" + key + "\n"
		}
	}
	pl.change(Change{Kind: StepSSHKey, User: name, Path: path, Content: content, Previous: prev, Mode: "0600",
		Summary: "Let the key " + shortKey(key) + " (" + KeyLineFingerprint(key) + ") log in as " + name +
			": one line added to " + path + " (0600, and its .ssh folder 0700, both owned by " + name + ")"})
	return nil
}

// portRules expands "ssh" and "panel" into "22/tcp" style ports.
func (pl *planner) portRules(specs []string) ([]string, error) {
	var out []string
	for _, spec := range specs {
		switch spec {
		case "ssh":
			ports, err := pl.probe.SSHPorts(pl.ctx)
			if err != nil {
				return nil, err
			}
			for _, p := range ports {
				out = append(out, strconv.Itoa(p)+"/tcp")
			}
		case "panel":
			out = append(out, strconv.Itoa(pl.probe.PanelPort())+"/tcp")
		default:
			out = append(out, spec)
		}
	}
	return out, nil
}

// ruleFor finds the action UFW already has for port ("allow", "limit"…),
// counting a port-only rule ("allow 22") as covering 22/tcp.
func ruleFor(rules []string, port string) string {
	bare, _, _ := strings.Cut(port, "/")
	for _, r := range rules {
		f := strings.Fields(r)
		if len(f) == 2 && (f[1] == port || f[1] == bare) {
			return f[0]
		}
	}
	return ""
}

func (pl *planner) firewallRules(s Step) error {
	fw, err := pl.probe.Firewall(pl.ctx)
	if err != nil {
		return err
	}
	ports, err := pl.portRules(s.Ports)
	if err != nil {
		return err
	}
	action := "allow"
	if s.Kind == StepFirewallLimit {
		action = "limit"
	}
	for _, port := range ports {
		have := ruleFor(fw.Rules, port)
		// limit also lets traffic in, so it satisfies allow.
		if have == action || (action == "allow" && have == "limit") {
			pl.unchanged("The firewall already lets " + port + " in")
			continue
		}
		// An earlier change of this plan may add the same port (a limit
		// rule, which lets traffic in too, counts for allow).
		if slices.ContainsFunc(pl.plan.Changes, func(c Change) bool {
			return c.Rule == action+" "+port || (action == "allow" && c.Rule == "limit "+port)
		}) {
			continue
		}
		summary := "Let " + port + " through the firewall"
		if action == "limit" {
			summary = "Rate-limit new connections to " + port + " (6 in 30 seconds per address)"
		}
		pl.change(Change{Kind: s.Kind, Rule: action + " " + port, FromRule: have, Summary: summary})
	}
	return nil
}

func (pl *planner) firewallEnable() error {
	fw, err := pl.probe.Firewall(pl.ctx)
	if err != nil {
		return err
	}
	if fw.Active {
		pl.unchanged("The firewall is already on")
		return nil
	}
	pl.change(Change{Kind: StepFirewallEnable,
		Summary: "Turn the firewall on: from then on, only the ports above can be reached from outside"})
	return nil
}

func (pl *planner) guardAdmin() error {
	admins, err := pl.probe.AdminUsers(pl.ctx)
	if err != nil {
		return err
	}
	if len(admins) == 0 {
		return &BlockedError{Reason: "There is no admin user besides root yet. Create one first (Admin user), or this would lock you out."}
	}
	pl.unchanged("Admin users besides root: " + strings.Join(admins, ", "))
	return nil
}

func (pl *planner) guardKeyLogin() error {
	admins, err := pl.probe.AdminUsers(pl.ctx)
	if err != nil {
		return err
	}
	logins, err := pl.probe.SSHKeyLogins(pl.ctx, admins)
	if errors.Is(err, execx.ErrTimedOut) {
		// The scan reads newest first, so a recent key login would have
		// been found by now: refusing is the safe answer.
		return &BlockedError{Reason: "Searching the last 7 days of SSH logins took too long without finding an admin's key login. " +
			"Log in once with your key (ssh <user>@<this server>), then plan again: the newest logins are read first."}
	}
	if err != nil {
		return err
	}
	for _, u := range logins {
		if slices.Contains(admins, u) {
			pl.unchanged(u + " has logged in with an SSH key, so keys work")
			return nil
		}
	}
	return &BlockedError{Reason: "Nobody in the sudo group has logged in over SSH with a key in the last 7 days. " +
		"Log in once with your key (ssh <user>@<this server>), then plan again: turning passwords off before a key works would lock you out."}
}

// guardDockerIdle only matters when the plan changes settings so far (then
// the restart after it would run). A fresh Docker install has no
// containers, so it always passes.
func (pl *planner) guardDockerIdle() error {
	if !pl.settingsChanged() {
		return nil
	}
	n, err := pl.probe.RunningContainers(pl.ctx)
	if err != nil {
		return err
	}
	if n > 0 {
		return &BlockedError{Reason: fmt.Sprintf(
			"Docker is running %d container(s). Applying this needs a Docker restart, which would restart them too. "+
				"Untick \"Cap container logs\" to leave Docker's settings alone, or stop the containers first.", n)}
	}
	return nil
}

// refName is the input a single-placeholder field names. Validate made
// sure it is one.
func refName(field string) string {
	name, _ := placeholderOnly(field)
	return name
}
