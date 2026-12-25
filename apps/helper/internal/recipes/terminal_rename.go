package recipes

import (
	"context"
	"fmt"
	"io"
	"slices"
	"strings"
)

// Renaming an account. usermod -l renames it in /etc/passwd, /etc/shadow
// and every group's member list (sudo included), so those follow by
// themselves; the home folder, the account's own group and its crontab are
// moved here. It is refused while anything runs as the account: a logged-in
// shell or an app would carry on under a name that no longer exists, and
// usermod itself refuses then.

func (pl *planner) userRename(s Step) error {
	old, home, err := pl.personHome(s)
	if err != nil {
		return err
	}
	field := refName(s.Settings["name"])
	name := pl.settingString(s, "name")
	if name == old {
		pl.unchanged(old + " is already called " + name)
		return nil
	}
	if name == "root" {
		return InputErrors{{Field: field, Message: "root is taken by the system."}}
	}
	if info, err := pl.probe.User(pl.ctx, name); err != nil {
		return err
	} else if info.Exists {
		return InputErrors{{Field: field, Message: "There is already an account named " + name + "."}}
	}
	groupText, _, _, err := pl.probe.ReadFile(pl.ctx, groupFile)
	if err != nil {
		return err
	}
	groups := parseGroups(string(groupText))
	if _, taken := groups[name]; taken {
		return InputErrors{{Field: field, Message: "There is already a group named " + name + ", so the account's own group can't take that name."}}
	}
	if err := pl.refuseIfRunning(old); err != nil {
		return err
	}
	if err := pl.refuseIfApps(old); err != nil {
		return err
	}
	accounts, err := pl.passwd()
	if err != nil {
		return err
	}
	entry := accounts[old]

	moves := map[string]string{}
	var parts []string
	if home == "/home/"+old {
		newHome := "/home/" + name
		if _, taken, err := pl.probe.Readlink(pl.ctx, newHome); err != nil {
			return err
		} else if taken {
			return &BlockedError{Reason: newHome + " already exists, so " + old + "'s home folder can't move there. Move it away first."}
		}
		moves["home"], moves["fromHome"] = newHome, home
		parts = append(parts, "move the home folder "+home+" to "+newHome)
	} else {
		pl.warn(old + "'s home folder is " + home + ", not /home/" + old + ", so it stays where it is.")
	}
	if g, ok := groups[old]; ok && g.GID == entry.GID {
		moves["group"] = "rename"
		parts = append(parts, "rename the group "+old+" to "+name)
	}
	if _, _, has, err := pl.probe.ReadFile(pl.ctx, crontabsDir+old); err != nil {
		return err
	} else if has {
		moves["cron"] = "move"
		parts = append(parts, "move its crontab")
	}
	var member []string
	for _, g := range slices.Sorted(mapsKeys(groups)) {
		if g != old && slices.Contains(groups[g].Members, old) {
			member = append(member, g)
		}
	}
	summary := "Rename the account " + old + " to " + name
	if len(parts) > 0 {
		summary += ", " + strings.Join(parts, ", ")
	}
	if len(member) > 0 {
		summary += ". It stays in " + strings.Join(member, ", ")
	}
	pl.change(Change{Kind: StepUserRename, User: old, Target: name, Settings: moves, Summary: summary})

	if files := pl.sudoersMentioning(old); len(files) > 0 {
		pl.warn("These sudo rules name " + old + " and won't apply to " + name + " until you edit them (sudo visudo -f <file>): " + strings.Join(files, ", "))
	}
	pl.warn("Panel logins as " + old + " end. Log in again as " + name + ", and use " + name + " for SSH from now on.")
	return nil
}

// refuseIfRunning blocks the plan while any process runs as the account.
func (pl *planner) refuseIfRunning(user string) error {
	procs, err := pl.probe.Processes(pl.ctx)
	if err != nil {
		return err
	}
	var seen []string
	count := 0
	for _, p := range procs {
		if p.User != user {
			continue
		}
		count++
		if len(seen) < maxShownProcesses && !slices.Contains(seen, p.Comm) {
			seen = append(seen, p.Comm)
		}
	}
	if count == 0 {
		return nil
	}
	return &BlockedError{Reason: fmt.Sprintf("%d processes run as %s (%s). Log %s out of SSH and stop their apps first, then preview again.",
		count, user, strings.Join(seen, ", "), user)}
}

// refuseIfApps blocks the plan when the account runs apps deployed by the
// panel: their folders, PM2 home and records all carry the old name.
func (pl *planner) refuseIfApps(user string) error {
	names, err := pl.probe.ListDir(pl.ctx, AppsRecord)
	if err != nil {
		return err
	}
	var apps []string
	for _, file := range names {
		app, ok := strings.CutSuffix(file, ".json")
		if !ok {
			continue
		}
		r, err := pl.appRecord(app)
		if err != nil || r == nil {
			continue
		}
		if r.Settings.User == user {
			apps = append(apps, app)
		}
	}
	if len(apps) == 0 {
		return nil
	}
	return &BlockedError{Reason: user + " runs apps deployed by Panel (" + strings.Join(apps, ", ") + "). Their folders and settings use the name, so delete them on the Apps page first, or keep the name."}
}

// sudoersMentioning lists the files in /etc/sudoers.d that name the
// account as a whole word.
func (pl *planner) sudoersMentioning(user string) []string {
	const dir = "/etc/sudoers.d/"
	names, err := pl.probe.ListDir(pl.ctx, dir)
	if err != nil {
		return nil
	}
	var out []string
	for _, n := range names {
		data, _, ok, err := pl.probe.ReadFile(pl.ctx, dir+n)
		if err != nil || !ok {
			continue
		}
		for _, w := range strings.FieldsFunc(string(data), func(r rune) bool {
			return !(r == '_' || r == '-' || r >= 'a' && r <= 'z' || r >= '0' && r <= '9')
		}) {
			if w == user {
				out = append(out, dir+n)
				break
			}
		}
	}
	return out
}

// renameCommands are the commands renaming from → to, in order. The undo
// runs the same with the names swapped.
func renameCommands(from, to string, moves map[string]string, back bool) [][]string {
	argv := []string{usermod, "--login", to}
	if moves["home"] != "" {
		home := moves["home"]
		if back {
			home = moves["fromHome"]
		}
		argv = append(argv, "--home", home, "--move-home")
	}
	cmds := [][]string{append(argv, "--", from)}
	if moves["group"] != "" {
		cmds = append(cmds, []string{groupmodBin, "--new-name", to, "--", from})
	}
	if moves["cron"] != "" {
		cmds = append(cmds, []string{mvBin, "--no-target-directory", "--", crontabsDir + from, crontabsDir + to})
	}
	return cmds
}

func (a *Applier) applyRename(ctx context.Context, c Change, out io.Writer) (Undo, error) {
	if !usernamePattern.MatchString(c.User) || !usernamePattern.MatchString(c.Target) {
		return Undo{}, fmt.Errorf("refusing to rename %q to %q", c.User, c.Target)
	}
	undo := Undo{Kind: undoUserRename, User: c.Target, Target: c.User, Settings: c.Settings,
		Summary: "Rename " + c.Target + " back to " + c.User}
	for i, argv := range renameCommands(c.User, c.Target, c.Settings, false) {
		if err := a.Exec.Run(ctx, argv, out); err != nil {
			if i == 0 {
				// Nothing was renamed: there is nothing to undo.
				return Undo{Kind: undoNone, Summary: "Nothing was renamed"}, err
			}
			return undo, err
		}
	}
	return undo, nil
}

func (a *Applier) revertRename(ctx context.Context, u Undo, out io.Writer) error {
	if !usernamePattern.MatchString(u.User) || !usernamePattern.MatchString(u.Target) {
		return fmt.Errorf("refusing to rename %q to %q", u.User, u.Target)
	}
	// Only what the job got to: a rename that failed at the group leaves
	// the crontab and the group under the old name.
	moves := map[string]string{"home": u.Settings["home"], "fromHome": u.Settings["fromHome"]}
	if u.Settings["group"] != "" {
		text, _, _, err := a.Probe.ReadFile(ctx, groupFile)
		if err != nil {
			return err
		}
		if _, renamed := parseGroups(string(text))[u.User]; renamed {
			moves["group"] = "rename"
		}
	}
	if u.Settings["cron"] != "" {
		if _, _, moved, err := a.Probe.ReadFile(ctx, crontabsDir+u.User); err != nil {
			return err
		} else if moved {
			moves["cron"] = "move"
		}
	}
	cmds := renameCommands(u.User, u.Target, moves, true)
	// Back in reverse: the crontab and the group first, then the account.
	slices.Reverse(cmds)
	for _, argv := range cmds {
		if err := a.Exec.Run(ctx, argv, out); err != nil {
			return err
		}
	}
	return nil
}
