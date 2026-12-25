package recipes

import (
	"context"
	"errors"
	"fmt"
	"io"
	"path"
	"strings"
)

// Neovim from its official release, and a starter config for one account.
// Distributions ship old Neovims (Ubuntu 24.04 has 0.9.5, Debian 12 0.7);
// kickstart.nvim and LazyVim need 0.10 or newer.

const (
	// StepNvimInstall unpacks the official release into /opt/nvim and links
	// /usr/local/bin/nvim to it, ahead of apt's /usr/bin/nvim on PATH.
	StepNvimInstall StepKind = "nvim.install"
	// StepNvimStarter clones a starter config into ~/.config/nvim as the
	// account, after moving an existing one aside.
	StepNvimStarter StepKind = "nvim.starter"

	undoNvimRemove  = "nvim.remove"
	undoNvimStarter = "nvim.starter-remove"

	nvimRoot = "/opt/nvim"
	nvimLink = "/usr/local/bin/nvim"
	lnBin    = "/usr/bin/ln"
	// nvimMarker records which release Panel unpacked, so a later plan
	// knows the folder is its own and which version it holds.
	nvimMarker = nvimRoot + "/PANEL_VERSION"
)

// nvimReleases are the releases the helper can install, with the sha256
// GitHub publishes for each archive (github.com/neovim/neovim/releases,
// 2026-12-25). Adding one is a reviewed change.
var nvimReleases = map[string]goRelease{
	"0.13.0": {
		SHA256: map[string]string{
			"amd64": "c5729f72f4e1928b5a986237f6b9e0751471724734389c3d6110dab857a805a0",
			"arm64": "2b7008f7f7dbf794b5d9e9a21422d629b4e46df98954b67eca1e0700c21f98b8",
		},
		Size: map[string]int64{"amd64": 11911366, "arm64": 11865065},
	},
}

// nvimStarter is a starter config pinned to a reviewed commit: cloning a
// moving branch would put whatever was pushed last into a person's editor.
type nvimStarter struct {
	Name   string
	Repo   string
	Commit string
}

var nvimStarters = map[string]nvimStarter{
	"kickstart": {Name: "kickstart.nvim", Repo: "https://github.com/nvim-lua/kickstart.nvim.git", Commit: "33f589f6116566c8d520f34a5528331f51134a4f"},
	"lazyvim":   {Name: "LazyVim", Repo: "https://github.com/LazyVim/starter.git", Commit: "803bc181d7c0d6d5eeba9274d9be49b287294d99"},
}

func nvimURL(version string) string {
	arch := map[string]string{"amd64": "x86_64", "arm64": "arm64"}[goArch]
	return fmt.Sprintf("https://github.com/neovim/neovim/releases/download/v%s/nvim-linux-%s.tar.gz", version, arch)
}

func validateNeovim(s Step, inputs map[string]*Input) error {
	if s.Kind == StepNvimInstall {
		return requireVersions("version", s.Version, inputs, func(v string) bool { _, ok := nvimReleases[v]; return ok })
	}
	if err := requireRef("user", s.User, inputs, InputUsername); err != nil {
		return err
	}
	return requireVersions("repo", s.Repo, inputs, func(v string) bool { _, ok := nvimStarters[v]; return ok })
}

func (pl *planner) nvimInstall(s Step) error {
	version := pl.values[refName(s.Version)].(string)
	rel, ok := nvimReleases[version]
	if !ok || rel.SHA256[goArch] == "" {
		return InputErrors{{Field: refName(s.Version), Message: "Neovim " + version + " isn't one the panel can install on " + goArch}}
	}
	target, linked, err := pl.probe.Readlink(pl.ctx, nvimLink)
	if err != nil {
		return err
	}
	if linked && target != nvimRoot+"/bin/nvim" {
		return &BlockedError{Reason: nvimLink + " already exists (another Neovim installed by hand), so it is left alone. Move it away first if you want the official release here."}
	}
	current, _, exists, err := pl.probe.ReadFile(pl.ctx, nvimMarker)
	if err != nil {
		return err
	}
	have := strings.TrimSpace(string(current))
	link := ""
	if !linked {
		link = nvimLink
	}
	switch {
	case have == version && !linked:
		pl.change(Change{Kind: StepNvimInstall, Version: version, FromVersion: have, Path: nvimRoot, Target: link,
			Summary: "Link " + nvimLink + " to Neovim " + version + " in " + nvimRoot})
	case have == version:
		pl.unchanged("Neovim " + version + " is already installed in " + nvimRoot)
	case exists:
		pl.change(Change{Kind: StepNvimInstall, Version: version, FromVersion: have, Path: nvimRoot, Target: link,
			Summary: fmt.Sprintf("Replace Neovim %s in %s with %s (download checked against its built-in sha256)", have, nvimRoot, version)})
	default:
		if inUse, err := pl.probe.DirExists(pl.ctx, nvimRoot); err != nil {
			return err
		} else if inUse {
			return &BlockedError{Reason: nvimRoot + " exists but the panel didn't put it there, so it is left alone. Move it away first."}
		}
		pl.change(Change{Kind: StepNvimInstall, Version: version, Path: nvimRoot, Target: link,
			Summary: fmt.Sprintf("Download Neovim %s (%d MB, checked against its built-in sha256) into %s and link %s to it", version, rel.Size[goArch]>>20, nvimRoot, nvimLink)})
	}
	return nil
}

func (a *Applier) applyNvim(ctx context.Context, c Change, out io.Writer) (Undo, error) {
	rel, ok := nvimReleases[c.Version]
	if !ok || rel.SHA256[goArch] == "" || c.Path != nvimRoot {
		return Undo{}, fmt.Errorf("no Neovim %s release for %s", c.Version, goArch)
	}
	undo := Undo{Kind: undoNvimRemove, Path: nvimRoot, Target: c.Target, Summary: "Delete " + nvimRoot}
	if c.FromVersion != c.Version {
		archive, err := a.Exec.Download(ctx, nvimURL(c.Version), rel.SHA256[goArch], rel.Size[goArch], out)
		if err != nil {
			return Undo{}, err
		}
		defer func() { _ = a.Exec.RemoveFile(archive) }()
		if c.FromVersion != "" {
			dir, err := a.Exec.JobDir()
			if err != nil {
				return Undo{}, err
			}
			undo.Backup = path.Join(dir, "nvim")
			undo.Summary = "Put Neovim " + c.FromVersion + " back in " + nvimRoot
			if err := a.Exec.Run(ctx, []string{mvBin, "--no-target-directory", "--", nvimRoot, undo.Backup}, out); err != nil {
				return Undo{}, err
			}
		}
		if err := a.Exec.MakeDir(nvimRoot, 0o755, ""); err != nil {
			return undo, err
		}
		// The archive's top folder is nvim-linux-<arch>; strip it so the
		// release lands in /opt/nvim whatever the architecture.
		if err := a.Exec.Run(ctx, []string{tarBin, "--no-same-owner", "--strip-components=1", "-C", nvimRoot, "-xzf", archive}, out); err != nil {
			return undo, err
		}
		if err := a.Exec.WriteFile(nvimMarker, []byte(c.Version+"\n"), 0o644); err != nil {
			return undo, err
		}
	} else {
		// Only the link was missing: undo removes the link, not the release.
		undo = Undo{Kind: undoNvimRemove, Target: c.Target, Summary: "Remove the link " + c.Target}
	}
	if c.Target != "" {
		_, _ = fmt.Fprintf(out, "Linking %s to %s/bin/nvim\n", c.Target, nvimRoot)
		// ln in its own unit, like apt: /usr is read-only inside the helper's
		// sandbox (ProtectSystem=yes), so the helper can't make this link
		// itself (0.6.1 failed here).
		if err := a.Exec.Run(ctx, []string{lnBin, "-s", "--no-target-directory", "--", nvimRoot + "/bin/nvim", c.Target}, out); err != nil {
			return undo, err
		}
	}
	return undo, nil
}

func (a *Applier) revertNvim(ctx context.Context, u Undo, out io.Writer) error {
	if u.Target != "" && u.Target != nvimLink {
		return fmt.Errorf("refusing to remove %q", u.Target)
	}
	if u.Target != "" {
		// rm -f in its own unit, for the same reason as ln above.
		if err := a.Exec.Run(ctx, []string{rmBin, "-f", "--", u.Target}, out); err != nil {
			return err
		}
	}
	if u.Path == "" {
		return nil
	}
	if u.Path != nvimRoot {
		return fmt.Errorf("refusing to remove %q", u.Path)
	}
	if err := a.Exec.Run(ctx, []string{rmBin, "-rf", "--one-file-system", "--", nvimRoot}, out); err != nil {
		return err
	}
	if u.Backup == "" {
		return nil
	}
	return a.Exec.Run(ctx, []string{mvBin, "--no-target-directory", "--", u.Backup, nvimRoot}, out)
}

// nvimBackupSuffix names where an existing ~/.config/nvim goes. A fixed
// name keeps the plan's fingerprint stable; a second backup is refused
// rather than overwriting the first.
const nvimBackupSuffix = ".before-panel"

func (pl *planner) nvimStarter(s Step) error {
	installed, err := pl.packages()
	if err != nil {
		return err
	}
	if !installed["git"] {
		return &BlockedError{Reason: "Git isn't installed, and the starter config is cloned with it. Install it first (Tools › Git)."}
	}
	name, home, err := pl.personHome(s)
	if err != nil {
		return err
	}
	key := pl.values[refName(s.Repo)].(string)
	starter := nvimStarters[key]
	dir := home + "/.config/nvim"
	gitConfig, _, _, err := pl.probe.ReadFile(pl.ctx, dir+"/.git/config")
	if err != nil {
		return err
	}
	if ParseGitConfig(string(gitConfig))["panel.starter"] == key+"@"+starter.Commit {
		pl.unchanged(name + " already has " + starter.Name + " in " + dir)
		return nil
	}
	_, exists, err := pl.probe.Readlink(pl.ctx, dir)
	if err != nil {
		return err
	}
	change := Change{Kind: StepNvimStarter, User: name, Path: dir, Target: key,
		Summary: "Clone " + starter.Name + " (commit " + starter.Commit[:7] + ") into " + dir + " as " + name}
	if exists {
		if _, taken, err := pl.probe.Readlink(pl.ctx, dir+nvimBackupSuffix); err != nil {
			return err
		} else if taken {
			return &BlockedError{Reason: dir + nvimBackupSuffix + " already holds an earlier backup. Move or delete it first, so it isn't lost."}
		}
		change.Backup = dir + nvimBackupSuffix
		change.Summary = "Move " + name + "'s current " + dir + " to " + change.Backup + ", then clone " + starter.Name + " (commit " + starter.Commit[:7] + ") in its place"
	}
	if _, _, has, err := pl.probe.ReadFile(pl.ctx, nvimMarker); err != nil {
		return err
	} else if !has {
		pl.warn("Panel's Neovim release isn't installed. If nvim on this server is the distribution's (0.9 or older), " + starter.Name + " won't start: install the official release first (Tools › Neovim).")
	}
	for _, pkg := range []string{"ripgrep", "unzip", "build-essential"} {
		if !installed[pkg] {
			pl.warn(starter.Name + " works best with " + pkg + " installed (searching, and building some plugins).")
		}
	}
	pl.change(change)
	return nil
}

// applyNvimStarter runs every command as the account: the folders are
// theirs, so root never moves or deletes anything through a link they made.
func (a *Applier) applyNvimStarter(ctx context.Context, c Change, out io.Writer) (Undo, error) {
	starter, ok := nvimStarters[c.Target]
	if !ok || !strings.HasSuffix(c.Path, "/.config/nvim") {
		return Undo{}, errors.New("unknown starter config")
	}
	undo := Undo{Kind: undoNvimStarter, User: c.User, Path: c.Path, Backup: c.Backup, Summary: "Delete the starter config"}
	if c.Backup != "" {
		undo.Summary = "Put " + c.User + "'s previous Neovim config back"
	}
	steps := [][]string{{"/usr/bin/mkdir", "-p", "--", path.Dir(c.Path)}}
	if c.Backup != "" {
		steps = append(steps, []string{mvBin, "--no-target-directory", "--", c.Path, c.Backup})
	}
	steps = append(steps,
		[]string{gitBin, "clone", "--quiet", "--", starter.Repo, c.Path},
		[]string{gitBin, "-C", c.Path, "reset", "--quiet", "--hard", starter.Commit},
		[]string{gitBin, "-C", c.Path, "config", "panel.starter", c.Target + "@" + starter.Commit},
	)
	for _, argv := range steps {
		if err := a.Exec.RunAs(ctx, c.User, argv, nil, out); err != nil {
			return undo, err
		}
	}
	_, _ = fmt.Fprintln(out, "Plugins install the first time "+c.User+" starts nvim (it needs the internet then).")
	return undo, nil
}

func (a *Applier) revertNvimStarter(ctx context.Context, u Undo, out io.Writer) error {
	if !strings.HasSuffix(u.Path, "/.config/nvim") || (u.Backup != "" && u.Backup != u.Path+nvimBackupSuffix) {
		return fmt.Errorf("refusing to touch %q", u.Path)
	}
	steps := [][]string{{rmBin, "-rf", "--one-file-system", "--", u.Path}}
	if u.Backup != "" {
		steps = append(steps, []string{mvBin, "--no-target-directory", "--", u.Backup, u.Path})
	}
	for _, argv := range steps {
		if err := a.Exec.RunAs(ctx, u.User, argv, nil, out); err != nil {
			return err
		}
	}
	return nil
}
