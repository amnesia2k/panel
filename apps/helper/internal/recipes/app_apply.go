package recipes

import (
	"context"
	"fmt"
	"io"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Applying the app steps, and undoing them.

// AppStartWait is how long app.check waits for a freshly started app to
// answer: a Node or Compose app can take a while to boot.
var AppStartWait = 60 * time.Second

// appCheckInterval is how often app.check asks.
var appCheckInterval = 2 * time.Second

// nvmUse loads nvm and picks the app's Node.js line.
func nvmUse(version string) string {
	if version == "" {
		version = "default"
	}
	return nvmPrelude + " && nvm use --silent " + version
}

// envLoad exports the app's .env when asked: every KEY=value line, as
// the shell reads it (quote values with spaces).
const envLoad = "set -a && { [ ! -f .env ] || . ./.env; } && set +a"

// appScript is the bash script that runs one of the app's commands in its
// folder as its account.
func appScript(s AppSettings, cmds ...string) string {
	parts := []string{}
	if s.Runtime == RuntimePM2 {
		parts = append(parts, nvmUse(s.NodeVersion))
	}
	parts = append(parts, "cd "+s.Dir())
	if s.LoadEnv {
		parts = append(parts, envLoad)
	}
	for _, c := range cmds {
		if c != "" {
			parts = append(parts, "{ "+c+"\n}")
		}
	}
	return strings.Join(parts, " && ")
}

// pm2Wrapper is what PM2 runs: the start command with the app's Node.js,
// its .env, and the port the panel checks and sites point at.
func pm2Wrapper(s AppSettings) string {
	parts := []string{nvmUse(s.NodeVersion), "export NODE_ENV=production"}
	if s.LoadEnv {
		parts = append(parts, envLoad)
	}
	parts = append(parts, "export PORT="+strconv.Itoa(s.Port), "exec "+s.Start)
	return strings.Join(parts, " && ")
}

// pm2 runs a PM2 command as the account, under its default Node.js.
func (a *Applier) pm2(ctx context.Context, ac AppChange, out io.Writer, args ...string) error {
	argv := append([]string{envBin, "NODE_VERSION=default", ac.Home + "/.nvm/nvm-exec", "pm2"}, args...)
	return a.Exec.RunAs(ctx, ac.Settings.User, argv, nil, out)
}

// gitRun runs git as the account with the app's key or token.
func (a *Applier) gitRun(ctx context.Context, ac AppChange, out io.Writer, args ...string) error {
	repo, err := ParseRepo(ac.Settings.Repo)
	if err != nil {
		return err
	}
	argv := append([]string{envBin}, GitEnv(ac.Home, ac.Settings.Name, repo)...)
	argv = append(append(argv, gitBin), args...)
	return a.Exec.RunAs(ctx, ac.Settings.User, argv, nil, out)
}

func (a *Applier) applyApp(ctx context.Context, c Change, out io.Writer) (Undo, bool, error) {
	none := func(why string) Undo { return Undo{Kind: undoNone, Summary: why} }
	switch c.Kind {
	case StepGitCredentials:
		undo := Undo{Kind: undoNone, Summary: "A replaced token can't be put back; it was never stored anywhere else"}
		script := "umask 077 && mkdir -p ~/.config/panel && cat > " + c.Path + ".tmp && mv -f -- " + c.Path + ".tmp " + c.Path
		return undo, true, a.Exec.RunAs(ctx, c.User, []string{bashBin, "-c", script}, []byte(c.Secret), out)
	case StepAppNode:
		if !nodeLinePattern.MatchString(c.Version) {
			return Undo{}, true, fmt.Errorf("bad Node.js line %q", c.Version)
		}
		before, err := a.Probe.ListDir(ctx, c.Path+"/versions/node")
		if err != nil {
			return Undo{}, true, err
		}
		prev := c.FromVersion
		undo := Undo{Kind: undoNodeRemove, User: c.User, Path: c.Path, Previous: &prev, Summary: "Remove the Node.js version this job installed"}
		runErr := a.Exec.RunAs(ctx, c.User, []string{bashBin, "-c", nvmPrelude + " --no-use && nvm install --no-progress " + c.Version}, nil, out)
		after, err := a.Probe.ListDir(ctx, c.Path+"/versions/node")
		if err != nil {
			return undo, true, err
		}
		for _, v := range after {
			if !slices.Contains(before, v) && nodeDirPattern.MatchString(v) {
				undo.Packages = append(undo.Packages, v)
			}
		}
		return undo, true, runErr
	case StepAppSync:
		ac := *c.App
		undo := Undo{Kind: undoAppRestore, App: &ac, Summary: "Put back commit " + short(ac.FromCommit) + " and restart it"}
		if ac.FromCommit == "" {
			undo.Summary = "Stop the app and empty " + ac.Settings.Dir()
		}
		return undo, true, a.sync(ctx, ac, ac.Commit, out)
	case StepAppBuild:
		return none("The undo of the update rebuilds the previous commit"), true,
			a.Exec.RunAs(ctx, c.App.Settings.User, []string{bashBin, "-c", appScript(c.App.Settings, c.App.Settings.Install, c.App.Settings.Build)}, nil, out)
	case StepAppMigrate:
		return none("Migrations aren't undone: write migrations that the previous version can live with"), true,
			a.Exec.RunAs(ctx, c.App.Settings.User, []string{bashBin, "-c", appScript(c.App.Settings, c.App.Settings.Migrate)}, nil, out)
	case StepAppStart:
		undo := none("The undo of the update restarts the previous version")
		if c.App.Previous != nil && c.App.FromCommit == c.App.Commit {
			// Only the settings changed: start it as it was.
			undo = Undo{Kind: undoAppStart, App: &AppChange{Settings: *c.App.Previous, Home: c.App.Home},
				Summary: "Restart the app with its previous settings"}
		}
		return undo, true, a.startApp(ctx, *c.App, out)
	case StepAppCheck:
		return none("A check changes nothing"), true, a.checkApp(ctx, c.URL, out)
	case StepAppStop:
		undo := Undo{Kind: undoAppStart, App: c.App, Summary: "Start the app again"}
		return undo, true, a.stopApp(ctx, *c.App, out)
	case StepAppDeleteFiles:
		undo := none("Deleted files can't be brought back")
		dir := c.App.Settings.Dir()
		if !strings.HasPrefix(dir, AppsRoot) || !slugPattern.MatchString(strings.TrimPrefix(dir, AppsRoot)) {
			return undo, true, fmt.Errorf("refusing to delete %q", dir)
		}
		// The account empties its own folder (it owns everything in it);
		// root only removes the then-empty folder.
		if err := a.Exec.RunAs(ctx, c.App.Settings.User, []string{findBin, dir, "-mindepth", "1", "-delete"}, nil, out); err != nil {
			return undo, true, err
		}
		return undo, true, a.Exec.RemoveFile(dir)
	}
	return Undo{}, false, nil
}

// sync clones the repository or moves the checkout to commit. Untracked
// files (.env, uploads) are kept; changed tracked files were refused by
// the plan.
func (a *Applier) sync(ctx context.Context, ac AppChange, commit string, out io.Writer) error {
	s := ac.Settings
	if !commitPattern.MatchString(commit) {
		return fmt.Errorf("bad commit %q", commit)
	}
	hasGit, err := a.Probe.DirExists(ctx, s.Dir()+"/.git")
	if err != nil {
		return err
	}
	if !hasGit {
		if err := a.gitRun(ctx, ac, out, "clone", "--branch", s.Branch, "--single-branch", "--", s.Repo, s.Dir()); err != nil {
			return err
		}
	} else {
		if err := a.gitRun(ctx, ac, out, "-C", s.Dir(), "remote", "set-url", "origin", s.Repo); err != nil {
			return err
		}
		if err := a.gitRun(ctx, ac, out, "-C", s.Dir(), "fetch", "--prune", "origin", "+refs/heads/"+s.Branch+":refs/remotes/origin/"+s.Branch); err != nil {
			return err
		}
		if err := a.gitRun(ctx, ac, out, "-C", s.Dir(), "checkout", "-B", s.Branch, "origin/"+s.Branch); err != nil {
			return err
		}
	}
	return a.gitRun(ctx, ac, out, "-C", s.Dir(), "reset", "--hard", commit)
}

func (a *Applier) startApp(ctx context.Context, ac AppChange, out io.Writer) error {
	s := ac.Settings
	if s.Runtime == RuntimeCompose {
		return a.Exec.RunAs(ctx, s.User, composeArgs(s, "up", "--detach", "--build", "--remove-orphans"), nil, out)
	}
	// PM2's daemon must run under the boot unit: one started from this job
	// would be stopped with the job's own unit.
	if err := a.Exec.Run(ctx, []string{systemctl, "start", pm2Service(s.User)}, out); err != nil {
		return err
	}
	// Deleted and started again rather than restarted, so changed settings
	// (port, command, Node.js line) take effect.
	_ = a.pm2(ctx, ac, io.Discard, "delete", s.Name)
	if err := a.pm2(ctx, ac, out, "start", bashBin, "--name", s.Name, "--cwd", s.Dir(), "--interpreter", "none", "--time",
		"--", "-c", pm2Wrapper(s)); err != nil {
		return err
	}
	return a.pm2(ctx, ac, out, "save", "--force")
}

func (a *Applier) stopApp(ctx context.Context, ac AppChange, out io.Writer) error {
	s := ac.Settings
	if s.Runtime == RuntimeCompose {
		return a.Exec.RunAs(ctx, s.User, composeArgs(s, "down", "--remove-orphans"), nil, out)
	}
	if err := a.Exec.Run(ctx, []string{systemctl, "start", pm2Service(s.User)}, out); err != nil {
		return err
	}
	if err := a.pm2(ctx, ac, out, "delete", s.Name); err != nil {
		_, _ = fmt.Fprintln(out, "PM2 had no process by that name; nothing to stop")
	}
	return a.pm2(ctx, ac, out, "save", "--force")
}

// checkApp waits for the app to answer on its port: any HTTP answer counts
// (a 404 or a login redirect still means it runs).
func (a *Applier) checkApp(ctx context.Context, url string, out io.Writer) error {
	deadline := time.Now().Add(AppStartWait)
	var last error
	for {
		status, err := a.Exec.HTTPStatus(ctx, url, "", false)
		if err == nil {
			_, _ = fmt.Fprintf(out, "%s answered %d\n", url, status)
			return nil
		}
		last = err
		if time.Now().After(deadline) {
			return fmt.Errorf("the app didn't answer on %s within %d seconds (%v). Its logs (on the app's page) usually say why: "+
				"a missing .env value, a crash on start, or listening on another port than PORT", url, int(AppStartWait.Seconds()), last)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(appCheckInterval):
		}
	}
}

// revertApp runs the app undos.
func (a *Applier) revertApp(ctx context.Context, u Undo, out io.Writer) (bool, error) {
	switch u.Kind {
	case undoAppStart:
		return true, a.startApp(ctx, *u.App, out)
	case undoAppRestore:
		ac := *u.App
		if ac.FromCommit == "" {
			_ = a.stopApp(ctx, ac, out)
			dir := ac.Settings.Dir()
			if !strings.HasPrefix(dir, AppsRoot) || !slugPattern.MatchString(strings.TrimPrefix(dir, AppsRoot)) {
				return true, fmt.Errorf("refusing to empty %q", dir)
			}
			return true, a.Exec.RunAs(ctx, ac.Settings.User, []string{findBin, dir, "-mindepth", "1", "-delete"}, nil, out)
		}
		prev := ac.Settings
		if ac.Previous != nil {
			prev = *ac.Previous
		}
		back := AppChange{Settings: prev, Home: ac.Home}
		if err := a.sync(ctx, back, ac.FromCommit, out); err != nil {
			return true, err
		}
		if prev.buildCommands() != "" {
			if err := a.Exec.RunAs(ctx, prev.User, []string{bashBin, "-c", appScript(prev, prev.Install, prev.Build)}, nil, out); err != nil {
				return true, err
			}
		}
		return true, a.startApp(ctx, back, out)
	}
	return false, nil
}

// checkAppChoices keeps the runtime and Node.js options to ones the app
// steps know.
func checkAppChoices(inputs map[string]*Input) error {
	for _, o := range inputs["runtime"].Options {
		if o != RuntimePM2 && o != RuntimeCompose {
			return fmt.Errorf("runtime: %q isn't a runtime", o)
		}
	}
	for _, o := range inputs["node_version"].Options {
		if o != "default" && !nodeLinePattern.MatchString(o) {
			return fmt.Errorf("node_version: %q isn't a Node.js line", o)
		}
	}
	return nil
}

// ControlApp starts, stops or restarts an app outside a deploy (the app
// page's buttons). A restart picks up a changed .env.
func (a *Applier) ControlApp(ctx context.Context, action string, ac AppChange, out io.Writer) error {
	s := ac.Settings
	switch action {
	case "start":
		return a.startApp(ctx, ac, out)
	case "stop":
		return a.stopApp(ctx, ac, out)
	case "restart":
		if s.Runtime == RuntimeCompose {
			// Recreated, not just restarted: Compose reads .env when it
			// creates a container.
			return a.Exec.RunAs(ctx, s.User, composeArgs(s, "up", "--detach", "--force-recreate"), nil, out)
		}
		if err := a.Exec.Run(ctx, []string{systemctl, "start", pm2Service(s.User)}, out); err != nil {
			return err
		}
		return a.pm2(ctx, ac, out, "restart", s.Name)
	}
	return fmt.Errorf("unknown action %q", action)
}
