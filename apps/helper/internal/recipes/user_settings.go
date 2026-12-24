package recipes

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"maps"
	"regexp"
	"slices"
	"strings"
)

// Per-account settings for tools: git's global config, and dotfiles in a
// person's home (~/.tmux.conf, ~/.vimrc). They change one account, never
// root's: root's dotfiles are where a mistake costs the most.

const (
	// StepGitConfig sets keys in an account's global git config, run as
	// that account (git config --global), so git writes its own file.
	StepGitConfig StepKind = "git.config"
	// StepUserFile writes a dotfile in an account's home, backed up first.
	StepUserFile StepKind = "user.file"

	undoGitConfig = "git.config"
)

// maxEmailLength is the longest address SMTP allows.
const maxEmailLength = 254

// gitKeys are the settings git.config may set, with the input types each
// may take. A key outside the list could run code (core.pager,
// core.sshCommand), so it is refused when the catalog loads.
var gitKeys = map[string][]InputType{
	"user.name":          {InputPerson},
	"user.email":         {InputEmail},
	"init.defaultBranch": {InputBranch},
	"pull.rebase":        {InputChoice},
}

// pullModes maps the pull.rebase choice to git's value.
var pullModes = map[string]string{"merge": "false", "rebase": "true"}

// userFilePattern is a dotfile directly in the home folder: no folders,
// so the panel never creates or follows one inside a home.
var userFilePattern = regexp.MustCompile(`^\.[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

func validateUserSettings(s Step, inputs map[string]*Input) error {
	if err := requireRef("user", s.User, inputs, InputUsername); err != nil {
		return err
	}
	if s.Kind == StepUserFile {
		if !userFilePattern.MatchString(s.Path) || strings.Contains(s.Path, "..") {
			return fmt.Errorf("path %q must be a dotfile in the home folder, like .tmux.conf", s.Path)
		}
		if s.Content == "" {
			return errors.New("content is required")
		}
		if s.Mode != "" && !modePattern.MatchString(s.Mode) {
			return fmt.Errorf("mode %q: four octal digits, like 0644", s.Mode)
		}
		if strings.ContainsAny(s.Comment, "\n\r") {
			return errors.New("comment must be one line")
		}
		return checkPlaceholders(s.Content, inputs)
	}
	if len(s.Settings) == 0 {
		return errors.New("settings is required")
	}
	for key, value := range s.Settings {
		types, ok := gitKeys[key]
		if !ok {
			return fmt.Errorf("settings: git.config can't set %q", key)
		}
		name, isRef := placeholderOnly(value)
		if !isRef {
			return fmt.Errorf("settings: %s must be a single {{ input }}", key)
		}
		in, found := inputs[name]
		if !found || !slices.Contains(types, in.Type) {
			return fmt.Errorf("settings: {{ %s }} must name a %s input", name, types[0])
		}
		if key == "pull.rebase" {
			for _, o := range in.Options {
				if _, known := pullModes[o]; !known {
					return fmt.Errorf("settings: pull.rebase options are merge and rebase, not %q", o)
				}
			}
		}
	}
	return nil
}

// personHome finds the home folder of the account named by the step's
// user input, refusing system accounts and root.
func (pl *planner) personHome(s Step) (string, string, error) {
	name := pl.values[refName(s.User)].(string)
	info, err := pl.probe.User(pl.ctx, name)
	if err != nil {
		return "", "", err
	}
	if info.System || name == "root" {
		return "", "", systemAccount(s.User, name)
	}
	if !info.Exists {
		return "", "", InputErrors{{Field: refName(s.User), Message: "There is no user named " + name}}
	}
	home := strings.TrimRight(info.Home, "/")
	if home == "" || !strings.HasPrefix(home, "/") {
		return "", "", &BlockedError{Reason: name + " has no home folder."}
	}
	return name, home, nil
}

func (pl *planner) userFile(s Step) error {
	name, home, err := pl.personHome(s)
	if err != nil {
		return err
	}
	body, err := Render(s.Content, pl.values)
	if err != nil {
		return err
	}
	file := s
	file.Path = home + "/" + s.Path
	before := len(pl.plan.Changes)
	if err := planWrite(pl.ctx, pl.plan, file, FileContent(pl.recipe.ID, s, body), pl.probe); err != nil {
		return err
	}
	if len(pl.plan.Changes) > before {
		c := &pl.plan.Changes[len(pl.plan.Changes)-1]
		c.Owner = name
		if c.Previous != nil {
			c.Summary = "Replace " + c.Path + " (the current one is backed up, and undo puts it back)"
		}
	}
	return nil
}

func (pl *planner) gitConfig(s Step) error {
	installed, err := pl.packages()
	if err != nil {
		return err
	}
	if !installed["git"] {
		return &BlockedError{Reason: "Git isn't installed. Install it first (Tools › Git)."}
	}
	name, home, err := pl.personHome(s)
	if err != nil {
		return err
	}
	current, _, _, err := pl.probe.ReadFile(pl.ctx, home+"/.gitconfig")
	if err != nil {
		return err
	}
	have := ParseGitConfig(string(current))
	want, from := map[string]string{}, map[string]string{}
	var parts []string
	for _, key := range slices.Sorted(maps.Keys(s.Settings)) {
		value, _ := pl.values[refName(s.Settings[key])].(string)
		if mapped, ok := pullModes[value]; ok && key == "pull.rebase" {
			value = mapped
		}
		if value == "" {
			continue // left empty: keep whatever is set
		}
		old := have[strings.ToLower(key)]
		if old == value {
			pl.unchanged(fmt.Sprintf("git's %s is already %s for %s", key, value, name))
			continue
		}
		want[key], from[key] = value, old
		parts = append(parts, key+" to "+value)
	}
	if len(want) == 0 {
		return nil
	}
	pl.change(Change{Kind: StepGitConfig, User: name, Settings: want, FromSettings: from,
		Summary: "Set git's " + strings.Join(parts, ", ") + " for " + name})
	return nil
}

// ParseGitConfig reads the plain "[section]" and "key = value" lines of a
// git config file into lower-cased "section.key" names. Subsections,
// includes and continuation lines are skipped: the keys git.config sets
// never use them, and a missed value only means the plan sets it again.
func ParseGitConfig(text string) map[string]string {
	values := map[string]string{}
	section := ""
	sc := bufio.NewScanner(strings.NewReader(text))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		switch {
		case line == "" || line[0] == '#' || line[0] == ';':
		case line[0] == '[':
			section = ""
			if end := strings.IndexByte(line, ']'); end > 0 && !strings.ContainsAny(line[1:end], " \"") {
				section = strings.ToLower(line[1:end])
			}
		case section != "":
			key, value, _ := strings.Cut(line, "=")
			key = strings.ToLower(strings.TrimSpace(key))
			value = strings.TrimSpace(value)
			if len(value) >= 2 && value[0] == '"' && value[len(value)-1] == '"' {
				value = value[1 : len(value)-1]
			}
			values[section+"."+key] = value
		}
	}
	return values
}

func (a *Applier) applyGitConfig(ctx context.Context, c Change, out io.Writer) (Undo, error) {
	undo := Undo{Kind: undoGitConfig, User: c.User, Settings: c.FromSettings, Summary: "Put " + c.User + "'s git settings back"}
	for _, key := range slices.Sorted(maps.Keys(c.Settings)) {
		_, _ = fmt.Fprintf(out, "git config --global %s %s\n", key, c.Settings[key])
		if err := a.Exec.RunAs(ctx, c.User, []string{gitBin, "config", "--global", key, c.Settings[key]}, nil, out); err != nil {
			return undo, err
		}
	}
	return undo, nil
}

func (a *Applier) revertGitConfig(ctx context.Context, u Undo, out io.Writer) error {
	for _, key := range slices.Sorted(maps.Keys(u.Settings)) {
		argv := []string{gitBin, "config", "--global", key, u.Settings[key]}
		if u.Settings[key] == "" {
			// It wasn't set before. --unset-all: git exits 5 for a key
			// that isn't there, and nothing else is wrong then.
			argv = []string{gitBin, "config", "--global", "--unset-all", key}
		}
		if err := a.Exec.RunAs(ctx, u.User, argv, nil, out); err != nil && u.Settings[key] != "" {
			return err
		}
	}
	return nil
}
