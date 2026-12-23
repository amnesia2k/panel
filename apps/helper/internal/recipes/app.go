package recipes

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// An app is the app recipe applied to one name: its repository checked out
// in /var/www/<name>, owned and run by a person's account (never root),
// built and started with PM2 or Docker Compose. Applying it again deploys
// the branch's newest commit; a failed deploy rolls back to the commit that
// was running. Its record (/var/lib/panel/apps/<name>.json, root-only) is
// what was last deployed, so the plan can tell "already deployed" from "a
// new commit was pushed".

// Runtimes.
const (
	RuntimePM2     = "pm2"
	RuntimeCompose = "compose"
)

// Where apps live.
const (
	AppsRoot   = "/var/www/"
	AppsRecord = "/var/lib/panel/apps/"
	// appRecordMode: the record holds no secret, but it is the panel's own
	// state, so only root reads it.
	appRecordMode = "0600"
	// appDirMode lets Nginx read a static build; the account owns it.
	appDirMode = "0755"
)

// Commands apps use, by absolute path.
const (
	gitBin  = "/usr/bin/git"
	findBin = "/usr/bin/find"
)

// appInputTypes are the app recipe's inputs, read by name.
var appInputTypes = map[string]InputType{
	"name": InputSlug, "user": InputUsername, "repo": InputRepo, "branch": InputBranch, "token": InputSecret,
	"runtime": InputChoice, "node_version": InputChoice, "install_command": InputCommand, "build_command": InputCommand,
	"migrate_command": InputCommand, "start_command": InputCommand, "port": InputPort, "load_env": InputBool,
}

// appRemoveInputTypes are app-remove's inputs.
var appRemoveInputTypes = map[string]InputType{"name": InputSlug, "delete_files": InputBool}

// AppSettings are an app's form, without the token.
type AppSettings struct {
	Name        string `json:"name"`
	User        string `json:"user"`
	Repo        string `json:"repo"`
	Branch      string `json:"branch"`
	Runtime     string `json:"runtime"`
	NodeVersion string `json:"nodeVersion"` // "default" or a line like "22"
	Install     string `json:"install,omitempty"`
	Build       string `json:"build,omitempty"`
	Migrate     string `json:"migrate,omitempty"`
	Start       string `json:"start,omitempty"`
	Port        int    `json:"port"`
	LoadEnv     bool   `json:"loadEnv"`
}

// Dir is where the app's checkout lives.
func (s AppSettings) Dir() string { return AppsRoot + s.Name }

// Inputs are the settings as the app recipe's inputs, to deploy it again.
func (s AppSettings) Inputs() map[string]any {
	return map[string]any{
		"name": s.Name, "user": s.User, "repo": s.Repo, "branch": s.Branch, "token": "", "runtime": s.Runtime,
		"node_version": s.NodeVersion, "install_command": s.Install, "build_command": s.Build, "migrate_command": s.Migrate,
		"start_command": s.Start, "port": s.Port, "load_env": s.LoadEnv,
	}
}

// AppRecord is what was last deployed.
type AppRecord struct {
	Settings AppSettings `json:"settings"`
	Commit   string      `json:"commit"`
}

// AppRecordPath is the record's file.
func AppRecordPath(name string) string { return AppsRecord + name + ".json" }

// ParseAppRecord reads a record file.
func ParseAppRecord(data []byte) (AppRecord, error) {
	var r AppRecord
	if err := json.Unmarshal(data, &r); err != nil {
		return r, err
	}
	if !slugPattern.MatchString(r.Settings.Name) {
		return r, errors.New("the record has no valid app name")
	}
	return r, nil
}

func appRecordContent(r AppRecord) string {
	b, _ := json.MarshalIndent(r, "", "  ")
	return string(b) + "\n"
}

// AppChange is what an app step needs at apply time, and what its undo
// needs to put the previous deploy back.
type AppChange struct {
	Settings AppSettings `json:"settings"`
	Home     string      `json:"home"`
	// Commit is the commit to check out; FromCommit the one there before
	// ("" for a new checkout).
	Commit     string `json:"commit,omitempty"`
	FromCommit string `json:"fromCommit,omitempty"`
	// Previous are the settings of the deploy being replaced, to rebuild and
	// restart it on rollback; nil for a first deploy.
	Previous *AppSettings `json:"previous,omitempty"`
}

// The app step kinds. Only the app recipes plan them.
const (
	StepAppDeploy StepKind = "app.deploy"
	StepAppRemove StepKind = "app.remove"
	// StepGitCredentials stores an https token for the app's account.
	StepGitCredentials StepKind = "git.credentials"
	// StepAppNode installs another Node.js line without changing the
	// account's default.
	StepAppNode    StepKind = "app.node"
	StepAppSync    StepKind = "app.sync"
	StepAppBuild   StepKind = "app.build"
	StepAppMigrate StepKind = "app.migrate"
	StepAppStart   StepKind = "app.start"
	StepAppCheck   StepKind = "app.check"
	StepAppStop    StepKind = "app.stop"
	// StepAppDeleteFiles deletes the checkout (app-remove, when asked).
	StepAppDeleteFiles StepKind = "app.delete-files"
)

// The app undo kinds.
const (
	// undoAppRestore puts the previous commit back, rebuilds and restarts
	// it, or for a first deploy stops the app and empties its folder.
	undoAppRestore = "app.restore"
	// undoAppStart starts a stopped app again (undo of app.stop).
	undoAppStart = "app.start"
)

// appSettings reads and checks the app form.
func (pl *planner) appSettings() (AppSettings, string, error) {
	v := pl.values
	s := AppSettings{
		Name: v["name"].(string), User: v["user"].(string), Repo: v["repo"].(string), Branch: v["branch"].(string),
		Runtime: v["runtime"].(string), NodeVersion: v["node_version"].(string), Install: v["install_command"].(string),
		Build: v["build_command"].(string), Migrate: v["migrate_command"].(string), Start: v["start_command"].(string),
		Port: v["port"].(int), LoadEnv: v["load_env"].(bool),
	}
	var errs InputErrors
	if s.Runtime == RuntimePM2 && s.Start == "" {
		errs = append(errs, FieldError{"start_command", "is required for an app PM2 runs: the command that starts it, like npm start"})
	}
	if s.Port == pl.probe.PanelPort() {
		errs = append(errs, FieldError{"port", "That is the panel's own port"})
	}
	if len(errs) > 0 {
		return s, "", errs
	}
	info, err := pl.probe.User(pl.ctx, s.User)
	if err != nil {
		return s, "", err
	}
	switch {
	case !info.Exists:
		return s, "", InputErrors{{Field: "user", Message: "There is no user named " + s.User}}
	case info.System:
		return s, "", InputErrors{{Field: "user", Message: s.User + " is a system account; apps run as a person's account (not root)"}}
	}
	home := strings.TrimRight(info.Home, "/")
	if !safeHomePattern.MatchString(home) || strings.Contains(home, "..") {
		return s, "", &BlockedError{Reason: s.User + "'s home folder (" + home + ") isn't a plain path."}
	}
	return s, home, nil
}

// app plans a deploy: everything from the folder to the health check, or
// nothing when the branch's newest commit already runs with these settings.
func (pl *planner) app(Step) error {
	s, home, err := pl.appSettings()
	if err != nil {
		return err
	}
	repo, _ := ParseRepo(s.Repo) // checked by the input type
	prev, err := pl.appRecord(s.Name)
	if err != nil {
		return err
	}
	if prev != nil && prev.Settings.User != s.User {
		return InputErrors{{Field: "user", Message: "An app can't move to another account. Delete it and add it again as " + s.User}}
	}
	if prev != nil && prev.Settings.Runtime != s.Runtime {
		return InputErrors{{Field: "runtime", Message: "An app can't switch between PM2 and Docker Compose. Delete it and add it again"}}
	}
	if err := pl.appRuntimeReady(s, home); err != nil {
		return err
	}
	if repo.SSH {
		if _, _, exists, err := pl.probe.ReadFile(pl.ctx, gitKeyPath(home, s.Name)+".pub"); err != nil {
			return err
		} else if !exists {
			return &BlockedError{Reason: "There is no deploy key for " + s.Name + " yet. Create it and add it to the repository first."}
		}
	}
	token := pl.values["token"].(string)
	head, err := pl.remoteHead(s, home, repo, token)
	if err != nil {
		return err
	}
	current, err := pl.checkout(s, home, prev)
	if err != nil {
		return err
	}
	running, err := AppRunning(pl.ctx, pl.probe, s, home)
	if err != nil {
		return err
	}
	var prevSettings *AppSettings
	if prev != nil {
		prevSettings = &prev.Settings
	}
	same := prev != nil && prev.Settings == s
	if current == head && same && running && token == "" {
		pl.unchanged(s.Name + " runs commit " + short(head) + " of " + s.Branch + ", the newest")
		return nil
	}
	ac := AppChange{Settings: s, Home: home, Commit: head, FromCommit: current, Previous: prevSettings}

	if err := pl.ensureDir(strings.TrimSuffix(AppsRoot, "/"), "0755"); err != nil {
		return err
	}
	if err := pl.dirEnsure(Step{Kind: StepDirEnsure, Path: s.Dir(), Mode: appDirMode, User: "{{ user }}"}); err != nil {
		return err
	}
	if token != "" {
		pl.change(Change{Kind: StepGitCredentials, User: s.User, Path: gitCredentials(home, s.Name), Secret: CredentialLine(repo, token),
			Summary: "Store the access token for " + repo.Host + " in " + gitCredentials(home, s.Name) + " (only " + s.User + " can read it)"})
	}
	if err := pl.appNode(s, home); err != nil {
		return err
	}
	switch {
	case current == "":
		pl.change(Change{Kind: StepAppSync, App: &ac, Summary: fmt.Sprintf("Clone %s (%s, commit %s) into %s as %s", s.Repo, s.Branch, short(head), s.Dir(), s.User)})
	case current != head:
		pl.change(Change{Kind: StepAppSync, App: &ac, Summary: fmt.Sprintf("Update %s from commit %s to %s (%s)", s.Dir(), short(current), short(head), s.Branch)})
	default:
		pl.unchanged(s.Dir() + " already has commit " + short(head))
	}
	newCode := current != head
	if cmds := s.buildCommands(); cmds != "" && (newCode || !same) {
		pl.change(Change{Kind: StepAppBuild, App: &ac, Summary: "Build it as " + s.User + ": " + cmds})
	}
	if s.Migrate != "" && (newCode || prev == nil) {
		pl.change(Change{Kind: StepAppMigrate, App: &ac, Summary: "Run the migration as " + s.User + ": " + s.Migrate + " (migrations aren't undone)"})
	}
	pl.change(Change{Kind: StepAppStart, App: &ac, Summary: s.startSummary(prev != nil || running)})
	pl.change(Change{Kind: StepAppCheck, App: &ac, URL: appURL(s.Port),
		Summary: fmt.Sprintf("Check the app answers on %s (waiting up to %d seconds)", appURL(s.Port), int(AppStartWait.Seconds()))})
	record := AppRecord{Settings: s, Commit: head}
	return planWrite(pl.ctx, pl.plan, Step{Kind: StepFileWrite, Path: AppRecordPath(s.Name), Mode: appRecordMode, Parents: true},
		appRecordContent(record), pl.probe)
}

func appURL(port int) string { return "http://127.0.0.1:" + strconv.Itoa(port) + "/" }

func short(commit string) string {
	if len(commit) > 7 {
		return commit[:7]
	}
	return commit
}

func (s AppSettings) buildCommands() string {
	var parts []string
	for _, c := range []string{s.Install, s.Build} {
		if c != "" {
			parts = append(parts, c)
		}
	}
	return strings.Join(parts, " && ")
}

func (s AppSettings) startSummary(restart bool) string {
	verb := "Start"
	if restart {
		verb = "Restart"
	}
	if s.Runtime == RuntimeCompose {
		return verb + " it with Docker Compose as " + s.User + " (docker compose up -d --build)"
	}
	return fmt.Sprintf("%s it with PM2 as %s: %s, on port %d, then pm2 save so it comes back after a reboot", verb, s.User, s.Start, s.Port)
}

func (pl *planner) appRecord(name string) (*AppRecord, error) {
	data, _, exists, err := pl.probe.ReadFile(pl.ctx, AppRecordPath(name))
	if err != nil || !exists {
		return nil, err
	}
	r, err := ParseAppRecord(data)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", AppRecordPath(name), err)
	}
	return &r, nil
}

// appRuntimeReady checks the account can run the app: PM2 set up through
// the Node.js and PM2 recipes, or Docker it may use.
func (pl *planner) appRuntimeReady(s AppSettings, home string) error {
	if s.Runtime == RuntimeCompose {
		installed, err := pl.packages()
		if err != nil {
			return err
		}
		if !installed["docker-ce"] && !installed["docker.io"] {
			return &BlockedError{Reason: "Docker isn't installed. Apply Docker in Server setup first."}
		}
		info, err := pl.probe.User(pl.ctx, s.User)
		if err != nil {
			return err
		}
		if !slices.Contains(info.Groups, "docker") {
			return &BlockedError{Reason: s.User + " can't use Docker yet. Apply Docker without sudo for " + s.User + " in Server setup first."}
		}
		return nil
	}
	dir, err := pl.defaultNodeDir(home + "/.nvm")
	if err != nil {
		return err
	}
	if dir == "" {
		return &BlockedError{Reason: "Node.js isn't set up for " + s.User + " yet. Apply Node.js and then PM2 for " + s.User + " in Server setup first."}
	}
	if _, _, exists, err := pl.probe.ReadFile(pl.ctx, dir+"/lib/node_modules/pm2/package.json"); err != nil {
		return err
	} else if !exists {
		return &BlockedError{Reason: "PM2 isn't set up for " + s.User + " yet. Apply PM2 for " + s.User + " in Server setup first."}
	}
	enabled, err := pl.probe.UnitEnabled(pl.ctx, pm2Service(s.User))
	if err != nil {
		return err
	}
	if !enabled {
		return &BlockedError{Reason: "PM2 doesn't start at boot for " + s.User + ". Apply PM2 for " + s.User + " in Server setup first."}
	}
	return nil
}

func pm2Service(user string) string { return "pm2-" + user + ".service" }

// appNode installs the Node.js line the app asks for, when the account
// doesn't have it yet. The account's default stays as it is.
func (pl *planner) appNode(s AppSettings, home string) error {
	if s.Runtime != RuntimePM2 || s.NodeVersion == "default" {
		return nil
	}
	nvmDir := home + "/.nvm"
	versions, err := pl.probe.ListDir(pl.ctx, nvmDir+"/versions/node")
	if err != nil {
		return err
	}
	if slices.ContainsFunc(versions, func(v string) bool { return strings.HasPrefix(v, "v"+s.NodeVersion+".") }) {
		pl.unchanged("Node.js " + s.NodeVersion + " is installed for " + s.User)
		return nil
	}
	alias, _, _, err := pl.probe.ReadFile(pl.ctx, nvmDir+"/alias/default")
	if err != nil {
		return err
	}
	pl.change(Change{Kind: StepAppNode, User: s.User, Path: nvmDir, Version: s.NodeVersion, FromVersion: strings.TrimSpace(string(alias)),
		Summary: "Install Node.js " + s.NodeVersion + " for " + s.User + " (the default stays as it is)"})
	return nil
}

// remoteHead asks the repository for the branch's newest commit, as the
// app's account with the app's own key or token.
func (pl *planner) remoteHead(s AppSettings, home string, repo Repo, token string) (string, error) {
	env, argv, stdin := GitWithToken(home, s.Name, repo, token, "ls-remote", s.Repo, "refs/heads/"+s.Branch)
	out, err := pl.probe.RunAsUser(pl.ctx, s.User, env, argv, stdin)
	var cmdErr *CommandError
	if errors.As(err, &cmdErr) {
		reason := GitAccessHint(repo, cmdErr.Output)
		if reason == "" {
			reason = "Git couldn't read the repository: " + lastLine([]byte(cmdErr.Output))
		}
		return "", &BlockedError{Reason: reason}
	}
	if err != nil {
		return "", err
	}
	fields := strings.Fields(string(out))
	if len(fields) < 2 || !commitPattern.MatchString(fields[0]) {
		return "", InputErrors{{Field: "branch", Message: "The repository has no branch named " + s.Branch}}
	}
	return fields[0], nil
}

// checkout reads which commit the folder has, "" if there is no checkout
// yet. Files changed on the server block the deploy: resetting would throw
// that work away.
func (pl *planner) checkout(s AppSettings, home string, prev *AppRecord) (string, error) {
	hasGit, err := pl.probe.DirExists(pl.ctx, s.Dir()+"/.git")
	if err != nil {
		return "", err
	}
	if !hasGit {
		entries, err := pl.probe.ListDir(pl.ctx, s.Dir())
		if err != nil {
			return "", err
		}
		if len(entries) > 0 {
			return "", &BlockedError{Reason: s.Dir() + " already has files in it that the panel didn't put there. Pick another name, or move them away."}
		}
		return "", nil
	}
	if prev == nil {
		return "", &BlockedError{Reason: s.Dir() + " already has a Git checkout the panel didn't make. Pick another name, or move it away."}
	}
	out, err := pl.probe.RunAsUser(pl.ctx, s.User, nil, []string{gitBin, "-C", s.Dir(), "rev-parse", "HEAD"}, nil)
	if err != nil {
		return "", fmt.Errorf("reading %s's commit: %w", s.Dir(), err)
	}
	commit := strings.TrimSpace(string(out))
	if !commitPattern.MatchString(commit) {
		return "", fmt.Errorf("%s: unexpected commit %q", s.Dir(), commit)
	}
	dirty, err := pl.probe.RunAsUser(pl.ctx, s.User, nil, []string{gitBin, "-C", s.Dir(), "status", "--porcelain", "--untracked-files=no"}, nil)
	if err != nil {
		return "", fmt.Errorf("reading %s's changes: %w", s.Dir(), err)
	}
	if changed := strings.Count(strings.TrimSpace(string(dirty)), "\n") + 1; strings.TrimSpace(string(dirty)) != "" {
		return "", &BlockedError{Reason: fmt.Sprintf("%d file(s) in %s were changed on the server (see git status there). "+
			"Commit them to the repository or discard them (git checkout -- .) first: a deploy would overwrite them.", changed, s.Dir())}
	}
	return commit, nil
}

// commitPattern is a full SHA-1 or SHA-256 commit id.
var commitPattern = regexp.MustCompile(`^([0-9a-f]{40}|[0-9a-f]{64})$`)

// appRemove stops an app and deletes its record, and its files if asked.
// The deploy key, the token and the .env file stay unless the files go.
func (pl *planner) appRemove(Step) error {
	name := pl.values["name"].(string)
	prev, err := pl.appRecord(name)
	if err != nil {
		return err
	}
	if prev == nil {
		return InputErrors{{Field: "name", Message: "The panel has no app named " + name}}
	}
	s := prev.Settings
	info, err := pl.probe.User(pl.ctx, s.User)
	if err != nil {
		return err
	}
	ac := AppChange{Settings: s, Home: strings.TrimRight(info.Home, "/"), Commit: prev.Commit}
	stop := "Stop the app and remove it from PM2's list (pm2 delete " + s.Name + ", pm2 save)"
	if s.Runtime == RuntimeCompose {
		stop = "Stop and remove its containers (docker compose down; volumes and images are kept)"
	}
	pl.change(Change{Kind: StepAppStop, App: &ac, Summary: stop})
	content, mode, _, err := pl.probe.ReadFile(pl.ctx, AppRecordPath(name))
	if err != nil {
		return err
	}
	prevContent := string(content)
	pl.change(Change{Kind: StepFileRemove, Path: AppRecordPath(name), Previous: &prevContent, Mode: modeString(mode),
		Summary: "Delete the panel's record of " + name})
	if pl.values["delete_files"].(bool) {
		pl.change(Change{Kind: StepAppDeleteFiles, App: &ac, Path: s.Dir(),
			Summary: "Delete " + s.Dir() + " and everything in it, .env included (this can't be undone)"})
	} else {
		pl.unchanged(s.Dir() + " and its .env are kept")
	}
	pl.unchanged("The deploy key and stored token in " + s.User + "'s home are kept; remove the key from the repository's settings too")
	return nil
}
