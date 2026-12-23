package recipes

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"slices"
	"strconv"
	"strings"
)

// sshPortFile sorts before cloud-init's 50-cloud-init.conf, like the
// other ssh drop-ins. Port lines add up across files (unlike most sshd
// settings, where the first one wins).
const sshPortFile = "/etc/ssh/sshd_config.d/10-panel-port.conf"

const (
	sshSocket            = "ssh.socket"
	undoSSHSocketRestart = "ssh.socket-restart"
)

// sshPort plans moving SSH to a port in two applies, so the person is
// never cut off: first sshd listens on the new port next to the old ones
// (and the firewall lets it in); once a login through it is on record,
// "exclusive" makes it the only one.
func (pl *planner) sshPort(s Step) error {
	port := pl.values[refName(s.Port)].(int)
	exclusive := pl.values[refName(s.Exclusive)].(bool)
	current, err := pl.probe.SSHPorts(pl.ctx)
	if err != nil {
		return err
	}
	if len(current) == 0 {
		return &BlockedError{Reason: "The OpenSSH server isn't installed."}
	}
	if port == pl.probe.PanelPort() {
		return InputErrors{{Field: refName(s.Port), Message: "That is the panel's own port"}}
	}
	mainConf, _, _, err := pl.probe.ReadFile(pl.ctx, "/etc/ssh/sshd_config")
	if err != nil {
		return err
	}
	mainPorts := ParseConfigPorts(mainConf)

	want := append(slices.Clone(current), port)
	if exclusive {
		if err := pl.canCloseOtherPorts(port, current, mainPorts); err != nil {
			return err
		}
		want = []int{port}
	}
	slices.Sort(want)
	want = slices.Compact(want)

	if err := pl.sshPortFirewall(port, current); err != nil {
		return err
	}
	var b strings.Builder
	for _, p := range want {
		if !slices.Contains(mainPorts, p) {
			fmt.Fprintf(&b, "Port %d\n", p)
		}
	}
	// VERBOSE logs the port each connection arrives on: how the panel
	// knows a login through the new port worked before closing the old.
	b.WriteString("LogLevel VERBOSE\n")
	before := len(pl.plan.Changes)
	if err := planWrite(pl.ctx, pl.plan, Step{Kind: StepFileWrite, Path: sshPortFile, Mode: "0644"},
		FileContent(pl.recipe.ID, Step{}, b.String()), pl.probe); err != nil {
		return err
	}
	if len(pl.plan.Changes) == before {
		return nil
	}
	socket, err := pl.probe.UnitEnabled(pl.ctx, sshSocket)
	if err != nil {
		return err
	}
	ports := joinPorts(want)
	if socket {
		pl.change(Change{Kind: StepSSHSocketRestart, Unit: sshSocket,
			Summary: "Restart ssh.socket so SSH listens on " + ports + " (open sessions stay connected)"})
	} else {
		pl.change(Change{Kind: StepServiceReload, Unit: sshUnit,
			Summary: "Reload ssh so it listens on " + ports + " (open sessions stay connected)"})
	}
	if exclusive {
		for _, p := range current {
			if p != port {
				pl.unchanged(fmt.Sprintf("The firewall still lets %d/tcp in; remove that rule when you're sure (sudo ufw delete allow %d/tcp)", p, p))
			}
		}
	}
	return nil
}

func (pl *planner) canCloseOtherPorts(port int, current, mainPorts []int) error {
	if !slices.Contains(current, port) {
		return &BlockedError{Reason: fmt.Sprintf(
			"SSH doesn't listen on %d yet. Apply this with \"Close the other ports\" unticked first, log in through %d, then come back.", port, port)}
	}
	if slices.ContainsFunc(mainPorts, func(p int) bool { return p != port }) {
		return &BlockedError{Reason: "/etc/ssh/sshd_config sets Port itself (" + joinPorts(mainPorts) +
			"). Remove or comment out those lines, then plan again."}
	}
	n, err := pl.probe.SSHConnectionsOnPort(pl.ctx, port)
	if err != nil {
		return err
	}
	if n == 0 {
		return &BlockedError{Reason: fmt.Sprintf(
			"Nobody has connected over SSH on port %d in the last 7 days. Log in once through it (ssh -p %d <user>@<this server>), "+
				"then plan again: closing the other ports first could lock you out.", port, port)}
	}
	pl.unchanged(fmt.Sprintf("SSH connections came in on port %d, so it works", port))
	return nil
}

// sshPortFirewall lets the new port in before sshd moves to it, rate
// limited like the current SSH port if that one is.
func (pl *planner) sshPortFirewall(port int, current []int) error {
	fw, err := pl.probe.Firewall(pl.ctx)
	if err != nil {
		return err
	}
	if !fw.Installed {
		return nil
	}
	spec := strconv.Itoa(port) + "/tcp"
	if have := ruleFor(fw.Rules, spec); have == "allow" || have == "limit" {
		pl.unchanged("The firewall already lets " + spec + " in")
		return nil
	}
	kind, action := StepFirewallAllow, "allow"
	for _, p := range current {
		if ruleFor(fw.Rules, strconv.Itoa(p)+"/tcp") == "limit" {
			kind, action = StepFirewallLimit, "limit"
		}
	}
	pl.change(Change{Kind: kind, Rule: action + " " + spec, Summary: "Let " + spec + " through the firewall, before SSH moves to it"})
	return nil
}

// ParseConfigPorts reads uncommented "Port N" lines before any Match block.
func ParseConfigPorts(conf []byte) []int {
	var ports []int
	sc := bufio.NewScanner(strings.NewReader(string(conf)))
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) == 0 || strings.HasPrefix(f[0], "#") {
			continue
		}
		if strings.EqualFold(f[0], "Match") {
			break
		}
		if strings.EqualFold(f[0], "Port") && len(f) >= 2 {
			if n, err := strconv.Atoi(f[1]); err == nil {
				ports = append(ports, n)
			}
		}
	}
	return ports
}

func joinPorts(ports []int) string {
	s := make([]string, len(ports))
	for i, p := range ports {
		s[i] = strconv.Itoa(p)
	}
	return strings.Join(s, ", ")
}

// restartSSHSocket applies a port change on socket-activated SSH: the
// generator turns sshd_config's ports into ssh.socket's on daemon-reload.
func (a *Applier) restartSSHSocket(ctx context.Context, out io.Writer) error {
	if err := a.checkSSHConfig(ctx, out); err != nil {
		return err
	}
	if err := a.Exec.Run(ctx, []string{systemctl, "daemon-reload"}, out); err != nil {
		return err
	}
	return a.Exec.Run(ctx, []string{systemctl, "restart", sshSocket}, out)
}

// sshdRunDir is sshd's privilege separation folder. ssh.service creates it
// at start, so on socket-activated SSH (Ubuntu 24.04+) it is missing until
// the first connection after a boot, and `sshd -t` fails without it.
const sshdRunDir = "/run/sshd"

// checkSSHConfig runs `sshd -t` so broken settings are never loaded.
func (a *Applier) checkSSHConfig(ctx context.Context, out io.Writer) error {
	if err := a.Exec.MakeDir(sshdRunDir, 0o755, ""); err != nil {
		return err
	}
	if err := a.Exec.Run(ctx, []string{sshdBin, "-t"}, out); err != nil {
		return fmt.Errorf("sshd -t rejected the settings: %w", err)
	}
	return nil
}
