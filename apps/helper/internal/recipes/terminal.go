package recipes

import (
	"context"
	"fmt"
	"io"
	"maps"
	"slices"
	"strconv"
	"strings"
)

// Settings › your account and your terminal: what people otherwise do over
// SSH to make a server feel like theirs (TODO.md, Phase 6). Each step is
// planned and undoable like every other; per-account changes run as that
// account or write only inside its home, and root's account is refused.

const (
	// StepUserShell sets an account's login shell (usermod --shell).
	StepUserShell StepKind = "user.shell"
	// StepUserEditor sets EDITOR and VISUAL in the managed block of the
	// account's shell files, and git's core.editor.
	StepUserEditor StepKind = "user.editor"
	// StepEditorSystem picks the server's "editor" alternative, which
	// sudoedit, crontab -e and visudo fall back to.
	StepEditorSystem StepKind = "editor.system"
	// StepUserRename renames an account, its home folder, its own group
	// and its crontab.
	StepUserRename StepKind = "user.rename"
	// StepZshSetup clones Oh My Zsh, a theme and plugins at pinned commits
	// as the account and loads them from a managed block in ~/.zshrc.
	StepZshSetup StepKind = "zsh.setup"
	// StepShellProfile writes aliases, environment variables, PATH entries
	// and a prompt into a managed block of ~/.bashrc and ~/.zshrc.
	StepShellProfile StepKind = "shell.profile"
	// StepMotdParts turns Ubuntu's login-message parts on or off and adds
	// or removes Panel's own server-health part.
	StepMotdParts StepKind = "motd.parts"
	// StepDotfiles copies the dotfiles at the top of a Git repository into
	// the account's home, each one previewed and backed up.
	StepDotfiles StepKind = "dotfiles.import"

	undoUserShell    = "user.shell"
	undoEditorSystem = "editor.system"
	undoUserRename   = "user.rename"
	undoZshRemove    = "zsh.remove"
	undoMotdPart     = "motd.part"
)

// Commands of these steps, by absolute path.
const (
	groupmodBin          = "/usr/sbin/groupmod"
	updateAlternatives   = "/usr/bin/update-alternatives"
	chmodBin             = "/usr/bin/chmod"
	editorAlternative    = "/etc/alternatives/editor"
	crontabsDir          = "/var/spool/cron/crontabs/"
	passwdFile           = "/etc/passwd"
	groupFile            = "/etc/group"
	defaultUserFileMode  = "0644"
	maxShownProcesses    = 5
	terminalSettingsPage = "Settings › Your account and terminal"
)

// terminalFields are what each of these steps takes. Every value in their
// settings is a single {{ input }} of the type terminalSettings names.
var terminalFields = map[StepKind][]string{
	StepUserShell:    {"user", "settings"},
	StepUserEditor:   {"user", "settings"},
	StepEditorSystem: {"settings"},
	StepUserRename:   {"user", "settings"},
	StepZshSetup:     {"user", "settings"},
	StepShellProfile: {"user", "settings"},
	StepMotdParts:    {"settings"},
	StepDotfiles:     {"user", "settings"},
}

// terminalSettings: each step's settings keys and the input type each takes.
// All are required, so a recipe can't leave one out by mistake.
var terminalSettings = map[StepKind]map[string]InputType{
	StepUserShell:    {"shell": InputChoice},
	StepUserEditor:   {"editor": InputChoice},
	StepEditorSystem: {"editor": InputChoice},
	StepUserRename:   {"name": InputUsername},
	StepZshSetup:     {"theme": InputChoice, "plugins": InputChoices},
	StepShellProfile: {"aliases": InputAliases, "env": InputEnvVars, "path": InputPaths, "prompt": InputChoice},
	StepMotdParts:    {"hide": InputChoices, "health": InputBool},
	StepDotfiles:     {"repo": InputRepo},
}

// terminalOptions: the options a choice setting may offer, so a recipe can
// only offer what the helper knows how to set up.
var terminalOptions = map[string]func(string) bool{
	"shell":   func(o string) bool { _, ok := loginShells[o]; return ok },
	"editor":  func(o string) bool { _, ok := editors[o]; return ok },
	"theme":   func(o string) bool { _, ok := zshThemes[o]; return ok },
	"plugins": func(o string) bool { _, ok := zshPlugins[o]; return ok },
	"prompt":  func(o string) bool { _, ok := bashPrompts[o]; return ok },
	"hide":    func(o string) bool { return slices.Contains(motdParts, o) },
}

func init() {
	maps.Copy(allowedFields, terminalFields)
}

func isTerminalStep(k StepKind) bool { _, ok := terminalFields[k]; return ok }

func validateTerminal(s Step, inputs map[string]*Input) error {
	if slices.Contains(terminalFields[s.Kind], "user") {
		if err := requireRef("user", s.User, inputs, InputUsername); err != nil {
			return err
		}
	}
	want := terminalSettings[s.Kind]
	for key := range s.Settings {
		if _, ok := want[key]; !ok {
			return fmt.Errorf("settings: %s doesn't take %q", s.Kind, key)
		}
	}
	for _, key := range slices.Sorted(maps.Keys(want)) {
		value, ok := s.Settings[key]
		if !ok {
			return fmt.Errorf("settings: %s needs %q", s.Kind, key)
		}
		if err := requireRef("settings."+key, value, inputs, want[key]); err != nil {
			return err
		}
		known, limited := terminalOptions[key]
		if !limited {
			continue
		}
		for _, o := range inputs[refName(value)].Options {
			if !known(o) {
				return fmt.Errorf("settings: %s: %q isn't an option the helper knows", key, o)
			}
		}
	}
	return nil
}

// setting returns the resolved input a step's setting names.
func (pl *planner) setting(s Step, key string) any { return pl.values[refName(s.Settings[key])] }

func (pl *planner) settingString(s Step, key string) string {
	v, _ := pl.setting(s, key).(string)
	return v
}

func (pl *planner) stepTerminal(s Step) (bool, error) {
	switch s.Kind {
	case StepUserShell:
		return true, pl.userShell(s)
	case StepUserEditor:
		return true, pl.userEditor(s)
	case StepEditorSystem:
		return true, pl.editorSystem(s)
	case StepUserRename:
		return true, pl.userRename(s)
	case StepZshSetup:
		return true, pl.zshSetup(s)
	case StepShellProfile:
		return true, pl.shellProfile(s)
	case StepMotdParts:
		return true, pl.motdParts(s)
	case StepDotfiles:
		return true, pl.dotfiles(s)
	case StepHtopConfig:
		return true, pl.htopConfig(s)
	}
	return false, nil
}

func (a *Applier) applyTerminal(ctx context.Context, c Change, out io.Writer) (Undo, bool, error) {
	switch c.Kind {
	case StepHtopConfig:
		undo, err := a.applyHtop(ctx, c, out)
		return undo, true, err
	case StepUserShell:
		undo := Undo{Kind: undoNone, Summary: "The previous shell was unknown, so it can't be put back"}
		if from := c.FromSettings["shell"]; from != "" {
			undo = Undo{Kind: undoUserShell, User: c.User, Settings: map[string]string{"shell": from}, Summary: "Make " + from + " " + c.User + "'s shell again"}
		}
		return undo, true, a.Exec.Run(ctx, []string{usermod, "--shell", c.Settings["shell"], "--", c.User}, out)
	case StepEditorSystem:
		undo := Undo{Kind: undoEditorSystem, Target: c.FromSettings["editor"], Summary: "Let the system pick the editor again"}
		if undo.Target != "" {
			undo.Summary = "Make " + undo.Target + " the server's editor again"
		}
		return undo, true, a.Exec.Run(ctx, []string{updateAlternatives, "--set", "editor", c.Target}, out)
	case StepUserRename:
		undo, err := a.applyRename(ctx, c, out)
		return undo, true, err
	case StepZshSetup:
		undo, err := a.applyZshClone(ctx, c, out)
		return undo, true, err
	case StepMotdParts:
		undo := Undo{Kind: undoMotdPart, Path: c.Path, Settings: map[string]string{"mode": c.FromSettings["mode"]}, Summary: "Put " + c.Path + " back as it was"}
		if !strings.HasPrefix(c.Path, motdDir) {
			return Undo{}, true, fmt.Errorf("refusing to change %q", c.Path)
		}
		return undo, true, a.Exec.Run(ctx, []string{chmodBin, c.Mode, "--", c.Path}, out)
	}
	return Undo{}, false, nil
}

func (a *Applier) revertTerminal(ctx context.Context, u Undo, out io.Writer) (bool, error) {
	switch u.Kind {
	case undoHtopConfig:
		return true, a.revertHtop(ctx, u, out)
	case undoUserShell:
		return true, a.Exec.Run(ctx, []string{usermod, "--shell", u.Settings["shell"], "--", u.User}, out)
	case undoEditorSystem:
		if u.Target == "" {
			return true, a.Exec.Run(ctx, []string{updateAlternatives, "--auto", "editor"}, out)
		}
		return true, a.Exec.Run(ctx, []string{updateAlternatives, "--set", "editor", u.Target}, out)
	case undoUserRename:
		return true, a.revertRename(ctx, u, out)
	case undoZshRemove:
		return true, a.revertZshClone(ctx, u, out)
	case undoMotdPart:
		if !strings.HasPrefix(u.Path, motdDir) || !modePattern.MatchString(u.Settings["mode"]) {
			return true, fmt.Errorf("refusing to change %q", u.Path)
		}
		return true, a.Exec.Run(ctx, []string{chmodBin, u.Settings["mode"], "--", u.Path}, out)
	}
	return false, nil
}

// passwdEntry is one line of /etc/passwd.
type passwdEntry struct {
	Name     string
	UID, GID int
	Home     string
	Shell    string
}

// parsePasswd reads /etc/passwd's text into entries by name. Lines that
// don't parse are skipped: NIS "+" lines and the like aren't accounts the
// panel changes.
func parsePasswd(text string) map[string]passwdEntry {
	out := map[string]passwdEntry{}
	for _, line := range strings.Split(text, "\n") {
		f := strings.Split(line, ":")
		if len(f) != 7 {
			continue
		}
		uid, err1 := strconv.Atoi(f[2])
		gid, err2 := strconv.Atoi(f[3])
		if err1 != nil || err2 != nil {
			continue
		}
		out[f[0]] = passwdEntry{Name: f[0], UID: uid, GID: gid, Home: f[5], Shell: f[6]}
	}
	return out
}

// groupEntry is one line of /etc/group.
type groupEntry struct {
	Name    string
	GID     int
	Members []string
}

func parseGroups(text string) map[string]groupEntry {
	out := map[string]groupEntry{}
	for _, line := range strings.Split(text, "\n") {
		f := strings.Split(line, ":")
		if len(f) != 4 {
			continue
		}
		gid, err := strconv.Atoi(f[2])
		if err != nil {
			continue
		}
		var members []string
		if f[3] != "" {
			members = strings.Split(f[3], ",")
		}
		out[f[0]] = groupEntry{Name: f[0], GID: gid, Members: members}
	}
	return out
}

func (pl *planner) passwd() (map[string]passwdEntry, error) {
	data, _, _, err := pl.probe.ReadFile(pl.ctx, passwdFile)
	if err != nil {
		return nil, err
	}
	return parsePasswd(string(data)), nil
}

// Managed blocks: Panel's lines in a shell file sit between two marker
// lines, and only those lines are ever rewritten. The rest of ~/.bashrc is
// the person's, and a panel that rewrote it would lose their work.

func blockStart(name string) string { return "# >>> panel: " + name + " >>>" }
func blockEnd(name string) string   { return "# <<< panel: " + name + " <<<" }

// SetBlock returns text with the named block holding body: replaced where it
// is, added (at the top when top is set, else the end), or removed when body
// is empty. Everything outside the block is kept byte for byte.
func SetBlock(text, name, body string, top bool) string {
	start, end := blockStart(name), blockEnd(name)
	before, rest, found := strings.Cut(text, start+"\n")
	after := ""
	if found {
		_, tail, ok := strings.Cut(rest, end+"\n")
		if !ok {
			// A block without its end marker (edited by hand): its start
			// line goes, and the new block takes its place.
			tail = rest
		}
		after = tail
	}
	block := ""
	if body != "" {
		block = start + "\n# Written by Panel (" + terminalSettingsPage + "). Change it there: edits inside this block are replaced.\n" +
			strings.TrimRight(body, "\n") + "\n" + end + "\n"
	}
	if found {
		return before + block + after
	}
	if block == "" {
		return text
	}
	if top {
		return block + text
	}
	if text != "" && !strings.HasSuffix(text, "\n") {
		text += "\n"
	}
	if text != "" {
		text += "\n"
	}
	return text + block
}

// rcBlock plans setting one managed block in a file in the account's home.
// A missing file is created only when create is set: writing ~/.zshrc for
// someone who doesn't use zsh would only clutter their home.
func (pl *planner) rcBlock(owner, home, file, name, body string, top, create bool, what string) error {
	full := home + "/" + file
	current, mode, exists, err := pl.probe.ReadFile(pl.ctx, full)
	if err != nil {
		return err
	}
	if !exists && (!create || body == "") {
		return nil
	}
	next := SetBlock(string(current), name, body, top)
	if exists && next == string(current) {
		pl.unchanged(fmt.Sprintf("%s is already set in %s's ~/%s", what, owner, file))
		return nil
	}
	c := Change{Kind: StepUserFile, Path: full, Content: next, Mode: defaultUserFileMode, Owner: owner,
		Summary: fmt.Sprintf("Create ~/%s for %s with %s", file, owner, what)}
	if exists {
		prev := string(current)
		c.Previous = &prev
		c.Mode = modeString(mode)
		c.Summary = fmt.Sprintf("Set %s in Panel's block of %s's ~/%s (the rest of the file is kept; undo puts the old file back)", what, owner, file)
		if body == "" {
			c.Summary = fmt.Sprintf("Take Panel's %s block out of %s's ~/%s", name, owner, file)
		}
	}
	pl.change(c)
	return nil
}

// loginShells are the shells user.shell can set, with the path usermod
// records. zsh's postinst lists both /bin/zsh and /usr/bin/zsh in
// /etc/shells; /usr/bin is the real file on every supported release.
var loginShells = map[string]string{
	"bash": "/bin/bash",
	"zsh":  "/usr/bin/zsh",
}

// sameShell treats /bin/x and /usr/bin/x as one: on a merged-/usr system
// they are the same file.
func sameShell(a, b string) bool {
	return strings.TrimPrefix(a, "/usr") == strings.TrimPrefix(b, "/usr")
}

// zshStarter keeps zsh's first-run questions (zsh-newuser-install) away
// from someone whose shell just became zsh, with history and completion on.
const zshStarter = `HISTFILE=~/.zsh_history
HISTSIZE=10000
SAVEHIST=10000
setopt share_history hist_ignore_dups
autoload -Uz compinit && compinit`

func (pl *planner) userShell(s Step) error {
	name, home, err := pl.personHome(s)
	if err != nil {
		return err
	}
	key := pl.settingString(s, "shell")
	want := loginShells[key]
	accounts, err := pl.passwd()
	if err != nil {
		return err
	}
	current := accounts[name].Shell
	if current != "" && sameShell(current, want) {
		pl.unchanged(name + "'s shell is already " + key)
	} else {
		summary := fmt.Sprintf("Make %s (%s) %s's login shell. It takes effect the next time they log in", key, want, name)
		if current != "" {
			summary += " (now " + current + ")"
		}
		pl.change(Change{Kind: StepUserShell, User: name, Settings: map[string]string{"shell": want},
			FromSettings: map[string]string{"shell": current}, Summary: summary})
	}
	if key != "zsh" {
		return nil
	}
	// Only for someone with no ~/.zshrc: an existing one is theirs, set
	// up the way they like.
	if _, _, has, err := pl.probe.ReadFile(pl.ctx, home+"/.zshrc"); err != nil || has {
		return err
	}
	return pl.rcBlock(name, home, ".zshrc", "zsh-basics", zshStarter, false, true, "history and completion for zsh")
}

// editors are the editors user.editor can set: the command EDITOR names,
// and the path the "editor" alternative takes (the package registers it).
var editors = map[string]struct{ Command, Alternative string }{
	"nano":   {"nano", "/bin/nano"},
	"vim":    {"vim", "/usr/bin/vim.basic"},
	"neovim": {"nvim", "/usr/bin/nvim"},
}

func (pl *planner) userEditor(s Step) error {
	name, home, err := pl.personHome(s)
	if err != nil {
		return err
	}
	ed := editors[pl.settingString(s, "editor")]
	body := "export EDITOR=" + ed.Command + "\nexport VISUAL=" + ed.Command
	what := ed.Command + " as the editor"
	if err := pl.rcBlock(name, home, ".bashrc", "editor", body, false, true, what); err != nil {
		return err
	}
	if err := pl.rcBlock(name, home, ".zshrc", "editor", body, false, false, what); err != nil {
		return err
	}
	installed, err := pl.packages()
	if err != nil {
		return err
	}
	if !installed["git"] {
		return nil
	}
	current, _, _, err := pl.probe.ReadFile(pl.ctx, home+"/.gitconfig")
	if err != nil {
		return err
	}
	old := ParseGitConfig(string(current))["core.editor"]
	if old == ed.Command {
		pl.unchanged("git already opens " + ed.Command + " for " + name)
		return nil
	}
	pl.change(Change{Kind: StepGitConfig, User: name, Settings: map[string]string{"core.editor": ed.Command},
		FromSettings: map[string]string{"core.editor": old}, Summary: "Set git's core.editor to " + ed.Command + " for " + name})
	return nil
}

func (pl *planner) editorSystem(s Step) error {
	key := pl.settingString(s, "editor")
	want := editors[key].Alternative
	current, _, err := pl.probe.Readlink(pl.ctx, editorAlternative)
	if err != nil {
		return err
	}
	if current == want {
		pl.unchanged(key + " is already the server's editor")
		return nil
	}
	summary := "Make " + want + " the server's editor for every account (sudoedit, crontab -e and visudo use it when no EDITOR is set)"
	if current != "" {
		summary += ", instead of " + current
	}
	pl.change(Change{Kind: StepEditorSystem, Target: want, FromSettings: map[string]string{"editor": current}, Summary: summary})
	return nil
}
