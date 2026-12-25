package recipes

import (
	"slices"
)

// The SSH login message. Ubuntu builds it from the scripts in
// /etc/update-motd.d (pam_motd runs the executable ones at each login), so
// a part is turned off by taking away its execute bit, the way Ubuntu's
// own docs say: the file stays, and a package upgrade keeps the choice.

const (
	motdDir = "/etc/update-motd.d/"
	// motdHealth is Panel's own part: the server's name and health. 60
	// puts it after the header and the help text, before the news.
	motdHealth = motdDir + "60-panel-health"
)

// motdParts are the parts the form can turn off: Ubuntu's, by file name.
var motdParts = []string{
	"00-header",
	"10-help-text",
	"50-landscape-sysinfo",
	"50-motd-news",
	"85-fwupd",
	"88-esm-announce",
	"91-contract-ua-esm-status",
	"91-release-upgrade",
	"92-unattended-upgrades",
	"95-hwe-eol",
	"97-overlayroot",
	"98-fsck-at-reboot",
	"98-reboot-required",
}

// motdHealthScript prints the name, uptime, load, memory and root disk use.
// Plain POSIX sh with coreutils and procps: pam_motd runs it as root at
// every SSH login, so it reads and prints, nothing else, and is quick.
const motdHealthScript = `#!/bin/sh
# Panel: the server's name and health at SSH login (Settings › Your account
# and terminal › Login message). Turn it off there; undo removes it.
host=$(hostname)
up=$(uptime -p 2>/dev/null | sed 's/^up //')
load=$(cut -d' ' -f1-3 /proc/loadavg)
mem=$(free -m 2>/dev/null | awk '/^Mem:/ {printf "%d of %d MB used", $3, $2}')
disk=$(df -h / 2>/dev/null | awk 'NR==2 {printf "%s of %s used (%s)", $3, $2, $5}')
printf '\n  %s\n' "$host"
printf '  Up %s, load %s\n' "$up" "$load"
printf '  Memory: %s\n' "$mem"
printf '  Disk /: %s\n\n' "$disk"
`

func (pl *planner) motdParts(s Step) error {
	hide, _ := pl.setting(s, "hide").([]string)
	present, err := pl.probe.ListDir(pl.ctx, motdDir)
	if err != nil {
		return err
	}
	for _, part := range motdParts {
		if !slices.Contains(present, part) {
			if slices.Contains(hide, part) {
				pl.unchanged(part + " isn't on this server")
			}
			continue
		}
		p := motdDir + part
		_, mode, exists, err := pl.probe.ReadFile(pl.ctx, p)
		if err != nil || !exists {
			continue
		}
		on := mode.Perm()&0o111 != 0
		off := slices.Contains(hide, part)
		switch {
		case off && on:
			pl.change(Change{Kind: StepMotdParts, Path: p, Mode: "0644", FromSettings: map[string]string{"mode": modeString(mode)},
				Summary: "Hide " + part + " from the login message (chmod -x " + p + ")"})
		case !off && !on:
			pl.change(Change{Kind: StepMotdParts, Path: p, Mode: "0755", FromSettings: map[string]string{"mode": modeString(mode)},
				Summary: "Show " + part + " in the login message again (chmod +x " + p + ")"})
		}
	}
	health, _ := pl.setting(s, "health").(bool)
	if health {
		return planWrite(pl.ctx, pl.plan, Step{Kind: StepFileWrite, Path: motdHealth, Mode: "0755"}, motdHealthScript, pl.probe)
	}
	current, mode, exists, err := pl.probe.ReadFile(pl.ctx, motdHealth)
	if err != nil || !exists {
		return err
	}
	prev := string(current)
	pl.change(Change{Kind: StepFileRemove, Path: motdHealth, Previous: &prev, Mode: modeString(mode),
		Summary: "Remove Panel's server health from the login message (" + motdHealth + ")"})
	return nil
}
