package recipes

import (
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"regexp"
	"slices"
	"strings"
)

// nvm v0.42.0 (github.com/nvm-sh/nvm, MIT, nvm/LICENSE.md), built into
// the helper so installing it never runs a script fetched at run time.
// These three files are what nvm's own installer puts in ~/.nvm.
//
//go:embed nvm/nvm.sh
var nvmSh string

//go:embed nvm/nvm-exec
var nvmExec string

//go:embed nvm/bash_completion
var nvmCompletion string

const nvmVersion = "0.42.0"

// nvmShSHA256 is nvm.sh's hash, to tell our copy from another nvm.
var nvmShSHA256 = func() string {
	sum := sha256.Sum256([]byte(nvmSh))
	return hex.EncodeToString(sum[:])
}()

// PM2 and its log rotation module, pinned (npm, 2026-12-04 and 2026-11-04).
const (
	pm2Version       = "7.1.4"
	pm2LogrotateSpec = "pm2-logrotate@3.0.1"
)

var (
	// nodeLinePattern is a Node.js major line, like "24".
	nodeLinePattern = regexp.MustCompile(`^[0-9]{2}$`)
	// nodeDirPattern is a version folder nvm makes, like "v24.24.0".
	nodeDirPattern = regexp.MustCompile(`^v[0-9]+\.[0-9]+\.[0-9]+$`)
	// safeHomePattern keeps home paths that go into a unit file plain.
	safeHomePattern = regexp.MustCompile(`^/[A-Za-z0-9._/-]+$`)
)

// nvmProfile is what nvm's installer adds to ~/.bashrc.
const nvmProfile = `export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"  # This loads nvm
[ -s "$NVM_DIR/bash_completion" ] && \. "$NVM_DIR/bash_completion"  # This loads nvm bash_completion
`

// nvmPrelude loads nvm in a non-interactive bash; nvm.sh isn't safe
// under set -e, so every script chains with &&.
const nvmPrelude = `export NVM_DIR="$HOME/.nvm"; . "$NVM_DIR/nvm.sh"`

const bashBin = "/bin/bash"

// person resolves a username input to a person's account and home folder;
// the account may be created by an earlier step of this plan.
func (pl *planner) person(field string) (string, string, error) {
	name := pl.values[refName(field)].(string)
	info, err := pl.probe.User(pl.ctx, name)
	if err != nil {
		return "", "", err
	}
	if info.System {
		return "", "", systemAccount(field, name)
	}
	home := info.Home
	if !info.Exists {
		if !pl.createdHere(name) {
			return "", "", InputErrors{{Field: refName(field), Message: "There is no user named " + name}}
		}
		home = "/home/" + name
	}
	home = strings.TrimRight(home, "/")
	if !safeHomePattern.MatchString(home) || strings.Contains(home, "..") {
		return "", "", &BlockedError{Reason: name + "'s home folder (" + home + ") isn't a plain path the panel can set Node up in."}
	}
	return name, home, nil
}

func (pl *planner) nodeInstall(s Step) error {
	name, home, err := pl.person(s.User)
	if err != nil {
		return err
	}
	nvmDir := home + "/.nvm"
	sum, exists, err := pl.probe.FileSHA256(pl.ctx, nvmDir+"/nvm.sh")
	if err != nil {
		return err
	}
	switch {
	case !exists:
		pl.change(Change{Kind: StepNvmInstall, User: name, Path: nvmDir, Version: nvmVersion,
			Summary: "Install nvm " + nvmVersion + " (built into the panel) for " + name + " in " + nvmDir})
	case sum == nvmShSHA256:
		pl.unchanged("nvm " + nvmVersion + " is installed for " + name)
	default:
		pl.unchanged(name + " already has nvm in " + nvmDir + "; the panel uses it as it is")
	}
	if err := pl.nvmProfile(name, home); err != nil {
		return err
	}

	line := pl.values[refName(s.Version)].(string)
	versions, err := pl.probe.ListDir(pl.ctx, nvmDir+"/versions/node")
	if err != nil {
		return err
	}
	alias, _, _, err := pl.probe.ReadFile(pl.ctx, nvmDir+"/alias/default")
	if err != nil {
		return err
	}
	current := strings.TrimSpace(string(alias))
	hasLine := slices.ContainsFunc(versions, func(v string) bool { return strings.HasPrefix(v, "v"+line+".") })
	switch {
	case hasLine && current == line:
		pl.unchanged("Node.js " + line + " is installed and is " + name + "'s default")
	case hasLine:
		pl.change(Change{Kind: StepNodeInstall, User: name, Path: nvmDir, Version: line, FromVersion: current,
			Summary: "Make Node.js " + line + " " + name + "'s default"})
	default:
		pl.change(Change{Kind: StepNodeInstall, User: name, Path: nvmDir, Version: line, FromVersion: current,
			Summary: "Install Node.js " + line + " (its newest release, from nodejs.org, checked against the published sha256) with npm, as " + name + "'s default"})
	}
	return nil
}

// nvmProfile adds nvm's lines to ~/.bashrc unless something set NVM_DIR.
func (pl *planner) nvmProfile(name, home string) error {
	path := home + "/.bashrc"
	current, mode, exists, err := pl.probe.ReadFile(pl.ctx, path)
	if err != nil {
		return err
	}
	if strings.Contains(string(current), "NVM_DIR") {
		pl.unchanged(path + " already loads nvm")
		return nil
	}
	c := Change{Kind: StepFileWrite, Path: path, Owner: name, Mode: "0644", Content: nvmProfile,
		Summary: "Load nvm in " + name + "'s shells (" + path + ")"}
	if exists {
		prev := string(current)
		c.Previous = &prev
		c.Mode = modeString(mode)
		c.Content = strings.TrimRight(prev, "\n") + "\n\n" + nvmProfile
	}
	pl.change(c)
	return nil
}

func (pl *planner) pm2Install(s Step) error {
	name, home, err := pl.person(s.User)
	if err != nil {
		return err
	}
	nvmDir := home + "/.nvm"
	nodeHere := slices.ContainsFunc(pl.plan.Changes, func(c Change) bool { return c.Kind == StepNodeInstall && c.User == name })
	if !nodeHere {
		dir, err := pl.defaultNodeDir(nvmDir)
		if err != nil {
			return err
		}
		if dir == "" {
			return &BlockedError{Reason: "Node.js isn't set up for " + name + " through nvm yet. Apply Node.js for " + name + " first."}
		}
		pkg, _, exists, err := pl.probe.ReadFile(pl.ctx, dir+"/lib/node_modules/pm2/package.json")
		if err != nil {
			return err
		}
		var meta struct{ Version string }
		if exists && json.Unmarshal(pkg, &meta) == nil {
			pl.unchanged("PM2 " + meta.Version + " is installed for " + name)
		} else {
			exists = false
		}
		if !exists {
			pl.change(pm2Change(name, nvmDir))
		}
	} else {
		pl.change(pm2Change(name, nvmDir))
	}

	unit := "pm2-" + name + ".service"
	unitPath := "/etc/systemd/system/" + unit
	if err := planWrite(pl.ctx, pl.plan, Step{Kind: StepFileWrite, Path: unitPath, Mode: "0644"},
		FileContent(pl.recipe.ID, Step{}, pm2Unit(name, home)), pl.probe); err != nil {
		return err
	}
	enabled, err := pl.probe.UnitEnabled(pl.ctx, unit)
	if err != nil {
		return err
	}
	if enabled {
		pl.unchanged(unit + " already starts PM2 at boot")
	} else {
		pl.change(Change{Kind: StepServiceEnable, Unit: unit, Summary: "Start PM2 for " + name + " now and at every boot (" + unit + ")"})
	}
	return nil
}

func pm2Change(name, nvmDir string) Change {
	return Change{Kind: StepPM2Install, User: name, Path: nvmDir, Version: pm2Version,
		Summary: "Install PM2 " + pm2Version + " and " + pm2LogrotateSpec + " (from npm) under " + name + "'s default Node.js"}
}

// defaultNodeDir is the newest installed version of the user's default
// Node line, "" if there is none.
func (pl *planner) defaultNodeDir(nvmDir string) (string, error) {
	alias, _, _, err := pl.probe.ReadFile(pl.ctx, nvmDir+"/alias/default")
	if err != nil {
		return "", err
	}
	line := strings.TrimPrefix(strings.TrimSpace(string(alias)), "v")
	if line == "" {
		return "", nil
	}
	versions, err := pl.probe.ListDir(pl.ctx, nvmDir+"/versions/node")
	if err != nil {
		return "", err
	}
	best := ""
	for _, v := range versions {
		if nodeDirPattern.MatchString(v) && (strings.HasPrefix(v, "v"+line+".") || v == "v"+line) && newerNode(v, best) {
			best = v
		}
	}
	if best == "" {
		return "", nil
	}
	return nvmDir + "/versions/node/" + best, nil
}

// newerNode compares "v24.2.0" style versions numerically.
func newerNode(a, b string) bool {
	if b == "" {
		return true
	}
	var x, y [3]int
	_, _ = fmt.Sscanf(a, "v%d.%d.%d", &x[0], &x[1], &x[2])
	_, _ = fmt.Sscanf(b, "v%d.%d.%d", &y[0], &y[1], &y[2])
	return slices.Compare(x[:], y[:]) > 0
}

// pm2Unit is the unit `pm2 startup systemd` would write, except that it
// reaches PM2 through nvm-exec and the default alias, so it keeps working
// when the default Node changes, and root never runs PM2 to make it.
func pm2Unit(name, home string) string {
	return fmt.Sprintf(`[Unit]
Description=PM2 process manager for %[1]s
Documentation=https://pm2.keymetrics.io/
After=network.target

[Service]
Type=forking
User=%[1]s
LimitNOFILE=infinity
LimitNPROC=infinity
LimitCORE=infinity
Environment=NODE_VERSION=default
Environment=PM2_HOME=%[2]s/.pm2
PIDFile=%[2]s/.pm2/pm2.pid
Restart=on-failure
ExecStart=%[2]s/.nvm/nvm-exec pm2 resurrect
ExecReload=%[2]s/.nvm/nvm-exec pm2 reload all
ExecStop=%[2]s/.nvm/nvm-exec pm2 kill

[Install]
WantedBy=multi-user.target
`, name, home)
}

// The undo kinds for Node.
const (
	undoNvmRemove  = "nvm.remove"
	undoNodeRemove = "node.remove"
	undoPM2Remove  = "pm2.remove"
)

func (a *Applier) applyNvm(c Change) (Undo, error) {
	undo := Undo{Kind: undoNvmRemove, User: c.User, Path: c.Path, Summary: "Delete " + c.Path}
	if err := a.Exec.MakeDir(c.Path, 0o755, c.User); err != nil {
		return Undo{}, err
	}
	for _, f := range []struct {
		name, body string
		mode       fs.FileMode
	}{{"nvm.sh", nvmSh, 0o644}, {"nvm-exec", nvmExec, 0o755}, {"bash_completion", nvmCompletion, 0o644}} {
		p := c.Path + "/" + f.name
		if err := a.Exec.WriteFile(p, []byte(f.body), f.mode); err != nil {
			return undo, err
		}
		if err := a.Exec.Chown(p, c.User); err != nil {
			return undo, err
		}
	}
	return undo, nil
}

func (a *Applier) applyNode(ctx context.Context, c Change, out io.Writer) (Undo, error) {
	if !nodeLinePattern.MatchString(c.Version) {
		return Undo{}, fmt.Errorf("bad Node.js line %q", c.Version)
	}
	versionsDir := c.Path + "/versions/node"
	before, err := a.Probe.ListDir(ctx, versionsDir)
	if err != nil {
		return Undo{}, err
	}
	prev := c.FromVersion
	undo := Undo{Kind: undoNodeRemove, User: c.User, Path: c.Path, Previous: &prev,
		Summary: "Remove the Node.js versions this job installed and restore the default"}
	script := nvmPrelude + " --no-use && nvm install " + c.Version + " && nvm alias default " + c.Version
	runErr := a.Exec.RunAs(ctx, c.User, []string{bashBin, "-c", script}, nil, out)
	after, err := a.Probe.ListDir(ctx, versionsDir)
	if err != nil {
		return undo, err
	}
	for _, v := range after {
		if !slices.Contains(before, v) && nodeDirPattern.MatchString(v) {
			undo.Packages = append(undo.Packages, v)
		}
	}
	return undo, runErr
}

func (a *Applier) applyPM2(ctx context.Context, c Change, out io.Writer) (Undo, error) {
	undo := Undo{Kind: undoPM2Remove, User: c.User, Summary: "Uninstall PM2"}
	// pm2 install starts PM2's daemon; save an (empty) list for the boot
	// unit's `pm2 resurrect`, then stop it: the unit starts it for real.
	script := nvmPrelude + " && npm install --global pm2@" + pm2Version +
		" && pm2 install " + pm2LogrotateSpec + " && pm2 save --force; s=$?; pm2 kill >/dev/null 2>&1; exit $s"
	return undo, a.Exec.RunAs(ctx, c.User, []string{bashBin, "-c", script}, nil, out)
}

func (a *Applier) revertNode(ctx context.Context, u Undo, out io.Writer) error {
	if !strings.HasSuffix(u.Path, "/.nvm") || !safeHomePattern.MatchString(u.Path) {
		return fmt.Errorf("refusing to remove %q", u.Path)
	}
	switch u.Kind {
	case undoNvmRemove:
		return a.Exec.RunAs(ctx, u.User, []string{rmBin, "-rf", "--one-file-system", "--", u.Path}, nil, out)
	case undoPM2Remove:
		script := nvmPrelude + "; pm2 kill >/dev/null 2>&1; npm uninstall --global pm2"
		return a.Exec.RunAs(ctx, u.User, []string{bashBin, "-c", script}, nil, out)
	}
	for _, v := range u.Packages {
		if !nodeDirPattern.MatchString(v) {
			return fmt.Errorf("refusing to remove %q", v)
		}
		if err := a.Exec.RunAs(ctx, u.User, []string{rmBin, "-rf", "--one-file-system", "--", u.Path + "/versions/node/" + v}, nil, out); err != nil {
			return err
		}
	}
	alias := u.Path + "/alias/default"
	if u.Previous == nil || *u.Previous == "" {
		return a.Exec.RunAs(ctx, u.User, []string{rmBin, "-f", "--", alias}, nil, out)
	}
	// Written back as it was ("lts/*", "22"...): nvm reads the file as is.
	if err := a.Exec.WriteFile(alias, []byte(*u.Previous), 0o644); err != nil {
		return err
	}
	return a.Exec.Chown(alias, u.User)
}
