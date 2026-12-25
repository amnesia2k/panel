package recipes

import (
	"context"
	"fmt"
	"io"
	"path"
	"slices"
	"strings"
)

// Zsh setup: Oh My Zsh, a theme and plugins, each cloned as the account at
// a reviewed commit (a moving branch would put whatever was pushed last
// into a person's shell; git checks every object against the commit's
// hash), and loaded from a managed block at the top of ~/.zshrc. No
// installer script is run: Oh My Zsh's install.sh rewrites ~/.zshrc whole
// and changes the shell, which the panel does as separate, undoable steps.
// Starship isn't offered: it is a binary download, not a Git checkout.

// zshComponent is one checkout, Dir relative to the home folder.
type zshComponent struct {
	Name, Repo, Commit, Dir string
}

const omzDir = ".oh-my-zsh"

// zshFramework is Oh My Zsh, pinned (github.com/ohmyzsh/ohmyzsh, 2026-12-22).
var zshFramework = zshComponent{"Oh My Zsh", "https://github.com/ohmyzsh/ohmyzsh.git", "85eb471f60886ff4344dc7ede65b247640ccb287", omzDir}

// zshThemes: "" components are themes Oh My Zsh ships. Pins from each
// repository's default branch on 2026-12-25; changing one is a reviewed change.
var zshThemes = map[string]zshComponent{
	"robbyrussell":  {Name: "robbyrussell"},
	"agnoster":      {Name: "agnoster"},
	"powerlevel10k": {"Powerlevel10k", "https://github.com/romkatv/powerlevel10k.git", "00919c410b0b831044202028b0d77caa1a3a2f5a", omzDir + "/custom/themes/powerlevel10k"},
	"pure":          {"Pure", "https://github.com/sindresorhus/pure.git", "d88d3653f578f8223b6ab28ce23b90440af87a88", omzDir + "/custom/themes/pure"},
}

var zshPlugins = map[string]zshComponent{
	"autosuggestions":     {"zsh-autosuggestions", "https://github.com/zsh-users/zsh-autosuggestions.git", "85919cd1ffa7d2d5412f6d3fe437ebdbeeec4fc5", omzDir + "/custom/plugins/zsh-autosuggestions"},
	"syntax-highlighting": {"zsh-syntax-highlighting", "https://github.com/zsh-users/zsh-syntax-highlighting.git", "0c549153c86faeac6078497c9c34a4abb11da001", omzDir + "/custom/plugins/zsh-syntax-highlighting"},
	"completions":         {"zsh-completions", "https://github.com/zsh-users/zsh-completions.git", "bb0a038d1f15020cfe5236e6979cf917bb004791", omzDir + "/custom/plugins/zsh-completions"},
}

// zshComponentByKey finds a component a change names, so apply only ever
// clones what is in these lists.
func zshComponentByKey(key string) (zshComponent, bool) {
	if key == "ohmyzsh" {
		return zshFramework, true
	}
	if c, ok := zshThemes[key]; ok && c.Repo != "" {
		return c, true
	}
	c, ok := zshPlugins[key]
	return c, ok
}

// ZshBlock is the ~/.zshrc block that loads Oh My Zsh with the theme and
// plugins. syntax-highlighting must be the last plugin (its README), and
// zsh-completions goes on fpath rather than in plugins (its README).
func ZshBlock(theme string, plugins []string) string {
	ohmy := []string{"git"}
	for _, p := range []string{"autosuggestions", "syntax-highlighting"} {
		if slices.Contains(plugins, p) {
			ohmy = append(ohmy, zshPlugins[p].Name)
		}
	}
	completions := slices.Contains(plugins, "completions")
	themeLine := theme
	switch theme {
	case "powerlevel10k":
		themeLine = "powerlevel10k/powerlevel10k"
	case "pure":
		themeLine = "" // Pure is loaded with promptinit below
	}
	var b strings.Builder
	b.WriteString("export ZSH=\"$HOME/" + omzDir + "\"\n")
	b.WriteString("ZSH_THEME=\"" + themeLine + "\"\n")
	b.WriteString("plugins=(" + strings.Join(ohmy, " ") + ")\n")
	if completions {
		b.WriteString("fpath+=(\"$ZSH/custom/plugins/zsh-completions/src\")\n")
	}
	b.WriteString("source \"$ZSH/oh-my-zsh.sh\"\n")
	if theme == "pure" {
		b.WriteString("fpath+=(\"$ZSH/custom/themes/pure\")\nautoload -U promptinit; promptinit\nprompt pure\n")
	}
	if theme == "powerlevel10k" {
		b.WriteString("# Run p10k configure to pick its look; it saves ~/.p10k.zsh.\n[[ -f ~/.p10k.zsh ]] && source ~/.p10k.zsh\n")
	}
	return b.String()
}

func (pl *planner) zshSetup(s Step) error {
	name, home, err := pl.personHome(s)
	if err != nil {
		return err
	}
	theme := pl.settingString(s, "theme")
	plugins, _ := pl.setting(s, "plugins").([]string)

	want := []string{"ohmyzsh"}
	if zshThemes[theme].Repo != "" {
		want = append(want, theme)
	}
	for _, p := range slices.Sorted(slices.Values(plugins)) {
		want = append(want, p)
	}
	for _, key := range want {
		comp, _ := zshComponentByKey(key)
		dir := home + "/" + comp.Dir
		gitConfig, _, _, err := pl.probe.ReadFile(pl.ctx, dir+"/.git/config")
		if err != nil {
			return err
		}
		if ParseGitConfig(string(gitConfig))["panel.pin"] == key+"@"+comp.Commit {
			pl.unchanged(comp.Name + " is already in " + dir)
			continue
		}
		if _, exists, err := pl.probe.Readlink(pl.ctx, dir); err != nil {
			return err
		} else if exists {
			// Put there by hand or by its own installer: theirs, used as it is.
			pl.unchanged(comp.Name + " is already in " + dir + " (not installed by Panel, so it is left as it is)")
			continue
		}
		pl.change(Change{Kind: StepZshSetup, User: name, Path: dir, Target: key,
			Summary: "Clone " + comp.Name + " (commit " + comp.Commit[:7] + ") into " + dir + " as " + name})
	}

	current, _, _, err := pl.probe.ReadFile(pl.ctx, home+"/.zshrc")
	if err != nil {
		return err
	}
	outside := SetBlock(string(current), "zsh", "", false)
	if strings.Contains(outside, "oh-my-zsh.sh") {
		pl.warn("~/.zshrc already loads Oh My Zsh outside Panel's block, so it would load twice. Remove those lines (Tools › Open config file) after applying.")
	}
	accounts, err := pl.passwd()
	if err != nil {
		return err
	}
	if sh := accounts[name].Shell; !sameShell(sh, loginShells["zsh"]) {
		pl.warn(name + "'s login shell isn't zsh yet, so none of this shows until it is: set it under " + terminalSettingsPage + " › Default shell.")
	}
	if theme == "powerlevel10k" || theme == "agnoster" {
		pl.warn("This theme draws symbols from a Nerd Font: install one on the computer you connect from and pick it in your terminal (the guide says how).")
	}
	return pl.rcBlock(name, home, ".zshrc", "zsh", ZshBlock(theme, plugins), true, true, "Oh My Zsh with the "+theme+" theme")
}

func (a *Applier) applyZshClone(ctx context.Context, c Change, out io.Writer) (Undo, error) {
	comp, ok := zshComponentByKey(c.Target)
	if !ok || !strings.HasSuffix(c.Path, "/"+comp.Dir) {
		return Undo{}, fmt.Errorf("unknown zsh component %q", c.Target)
	}
	undo := Undo{Kind: undoZshRemove, User: c.User, Path: c.Path, Target: c.Target, Summary: "Delete " + c.Path}
	for _, argv := range [][]string{
		{"/usr/bin/mkdir", "-p", "--", path.Dir(c.Path)},
		{gitBin, "clone", "--quiet", "--", comp.Repo, c.Path},
		{gitBin, "-C", c.Path, "reset", "--quiet", "--hard", comp.Commit},
		{gitBin, "-C", c.Path, "config", "panel.pin", c.Target + "@" + comp.Commit},
	} {
		if err := a.Exec.RunAs(ctx, c.User, argv, nil, out); err != nil {
			return undo, err
		}
	}
	return undo, nil
}

// revertZshClone deletes the checkout as the account, so root never follows
// a link the account made inside its own home.
func (a *Applier) revertZshClone(ctx context.Context, u Undo, out io.Writer) error {
	comp, ok := zshComponentByKey(u.Target)
	if !ok || !strings.HasSuffix(u.Path, "/"+comp.Dir) {
		return fmt.Errorf("refusing to delete %q", u.Path)
	}
	return a.Exec.RunAs(ctx, u.User, []string{rmBin, "-rf", "--one-file-system", "--", u.Path}, nil, out)
}
