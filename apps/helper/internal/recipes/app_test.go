package recipes

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"slices"
	"strings"
	"testing"
	"time"
)

const (
	commitA = "1111111111111111111111111111111111111111"
	commitB = "2222222222222222222222222222222222222222"
)

// appMachine is a server where alice has Node.js and PM2, the repository's
// main branch is at head, and the app may or may not be deployed yet.
type appMachine struct {
	*webMachine
	head     string
	checkout string // "" when /var/www/shop has no checkout
	dirty    string
	online   bool
	gitErr   string
	calls    [][]string
}

func newAppMachine() *appMachine {
	m := &appMachine{webMachine: newWebMachine(), head: commitB}
	m.users["alice"] = UserInfo{Exists: true, Home: "/home/alice", Groups: []string{"alice"}}
	m.files["/home/alice/.nvm/alias/default"] = "24"
	m.dirs["/home/alice/.nvm/versions/node"] = []string{"v24.4.0"}
	m.files["/home/alice/.nvm/versions/node/v24.4.0/lib/node_modules/pm2/package.json"] = `{"version":"7.1.4"}`
	m.files["/home/alice/.ssh/panel_shop.pub"] = "ssh-ed25519 AAAA panel-shop"
	m.files["/home/alice/.pm2/pm2.pid"] = "4242"
	m.enabled["pm2-alice.service"] = true
	m.dir["/var/www"] = DirInfo{Exists: true, Mode: 0o755, Owner: "root"}
	return m
}

func (m *appMachine) DirExists(_ context.Context, p string) (bool, error) {
	if p == "/var/www/shop/.git" {
		return m.checkout != "", nil
	}
	return true, nil
}

func (m *appMachine) RunAsUser(_ context.Context, user string, env []string, argv []string, _ []byte) ([]byte, error) {
	m.calls = append(m.calls, append([]string{"as:" + user}, argv...))
	joined := strings.Join(argv, " ")
	switch {
	case strings.Contains(joined, "ls-remote"):
		if m.gitErr != "" {
			return nil, &CommandError{Command: "git", Code: 128, Output: m.gitErr}
		}
		if !slices.ContainsFunc(env, func(e string) bool {
			return strings.Contains(e, "panel_shop") || strings.Contains(e, "PANEL_GIT_TOKEN")
		}) {
			return nil, errors.New("ls-remote without the app's key")
		}
		return []byte(m.head + "\trefs/heads/main\n"), nil
	case strings.Contains(joined, "rev-parse"):
		return []byte(m.checkout + "\n"), nil
	case strings.Contains(joined, "status --porcelain"):
		return []byte(m.dirty), nil
	case strings.Contains(joined, "pm2 jlist"):
		if !m.online {
			return []byte("[]"), nil
		}
		return []byte(`[{"name":"shop","monit":{"memory":1000,"cpu":1},"pm2_env":{"status":"online","restart_time":0,"pm_uptime":1}}]`), nil
	}
	return nil, nil
}

func appInputs(extra map[string]any) map[string]any {
	in := map[string]any{"name": "shop", "user": "alice", "repo": "git@github.com:acme/shop.git", "start_command": "npm start", "install_command": "npm ci", "build_command": "npm run build"}
	for k, v := range extra {
		in[k] = v
	}
	return in
}

// deployed makes the machine look like shop runs commit, deployed with in.
func (m *appMachine) deployed(t *testing.T, commit string, in map[string]any) {
	t.Helper()
	r, _ := mustCatalog(t).Get("app")
	values, err := r.ResolveInputs(in)
	if err != nil {
		t.Fatal(err)
	}
	s := AppSettings{Name: values["name"].(string), User: values["user"].(string), Repo: values["repo"].(string),
		Branch: values["branch"].(string), Runtime: values["runtime"].(string), NodeVersion: values["node_version"].(string),
		Install: values["install_command"].(string), Build: values["build_command"].(string), Migrate: values["migrate_command"].(string),
		Start: values["start_command"].(string), Port: values["port"].(int), LoadEnv: values["load_env"].(bool)}
	if m.modes == nil {
		m.modes = map[string]fs.FileMode{}
	}
	m.files[AppRecordPath("shop")] = appRecordContent(AppRecord{Settings: s, Commit: commit})
	m.modes[AppRecordPath("shop")] = 0o600
	m.checkout = commit
	m.online = true
	m.dir["/var/www/shop"] = DirInfo{Exists: true, Mode: 0o755, Owner: "alice"}
}

func mustCatalog(t *testing.T) *Catalog {
	t.Helper()
	c, err := LoadCatalog()
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestFirstDeployClonesBuildsStartsAndChecks(t *testing.T) {
	m := newAppMachine()
	p, err := plan(t, "app", appInputs(nil), m)
	if err != nil {
		t.Fatal(err)
	}
	want := []StepKind{StepDirEnsure, StepAppSync, StepAppBuild, StepAppStart, StepAppCheck, StepFileWrite}
	if got := kinds(p); !slices.Equal(got, want) {
		t.Fatalf("kinds\n got %v\nwant %v", got, want)
	}
	sync := p.Changes[1]
	if sync.App.Commit != commitB || sync.App.FromCommit != "" || !strings.Contains(sync.Summary, "Clone") {
		t.Fatalf("sync %+v", sync)
	}
	rec, err := ParseAppRecord([]byte(p.Changes[5].Content))
	if err != nil || rec.Commit != commitB || rec.Settings.Port != 3000 || p.Changes[5].Mode != "0600" {
		t.Fatalf("record %+v %v", rec, err)
	}
	if p.Changes[4].URL != "http://127.0.0.1:3000/" {
		t.Fatalf("check %+v", p.Changes[4])
	}
}

func TestDeployIsDoneUntilANewCommit(t *testing.T) {
	m := newAppMachine()
	m.deployed(t, commitB, appInputs(nil))
	p, err := plan(t, "app", appInputs(nil), m)
	if err != nil || len(p.Changes) != 0 {
		t.Fatalf("the newest commit runs: %v %v", err, kinds(p))
	}

	m.head = "3333333333333333333333333333333333333333"
	p, err = plan(t, "app", appInputs(map[string]any{"migrate_command": "npx prisma migrate deploy"}), m)
	if err != nil {
		t.Fatal(err)
	}
	want := []StepKind{StepAppSync, StepAppBuild, StepAppMigrate, StepAppStart, StepAppCheck, StepFileWrite}
	if got := kinds(p); !slices.Equal(got, want) {
		t.Fatalf("kinds %v", got)
	}
	if s := p.Changes[0]; s.App.FromCommit != commitB || s.App.Previous == nil || s.App.Previous.Migrate != "" {
		t.Fatalf("the update must remember what ran: %+v", s.App)
	}

	// Stopped, same commit and settings: only start and check it.
	m.head = commitB
	m.online = false
	p, _ = plan(t, "app", appInputs(nil), m)
	if got := kinds(p); !slices.Equal(got, []StepKind{StepAppStart, StepAppCheck}) {
		t.Fatalf("restart only: %v", got)
	}
}

func TestAppGuards(t *testing.T) {
	var blocked *BlockedError
	var inputErrs InputErrors

	m := newAppMachine()
	delete(m.files, "/home/alice/.ssh/panel_shop.pub")
	if _, err := plan(t, "app", appInputs(nil), m); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "deploy key") {
		t.Fatalf("no key: %v", err)
	}

	m = newAppMachine()
	m.gitErr = "git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository."
	if _, err := plan(t, "app", appInputs(nil), m); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "refused the deploy key") {
		t.Fatalf("refused key: %v", err)
	}

	m = newAppMachine()
	m.head = ""
	if _, err := plan(t, "app", appInputs(nil), m); !errors.As(err, &inputErrs) || inputErrs[0].Field != "branch" {
		t.Fatalf("missing branch: %v", err)
	}

	m = newAppMachine()
	m.enabled["pm2-alice.service"] = false
	if _, err := plan(t, "app", appInputs(nil), m); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "PM2") {
		t.Fatalf("no pm2 unit: %v", err)
	}

	m = newAppMachine()
	m.deployed(t, commitA, appInputs(nil))
	m.dirty = " M src/index.js\n M package.json\n"
	if _, err := plan(t, "app", appInputs(nil), m); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "2 file(s)") {
		t.Fatalf("changed files: %v", err)
	}

	m = newAppMachine()
	m.deployed(t, commitA, appInputs(nil))
	if _, err := plan(t, "app", appInputs(map[string]any{"user": "bob"}), m); err == nil {
		t.Fatal("moving an app to another account was accepted")
	}

	m = newAppMachine()
	if _, err := plan(t, "app", appInputs(map[string]any{"runtime": "compose"}), m); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "Docker") {
		t.Fatalf("compose without docker: %v", err)
	}

	m = newAppMachine()
	if _, err := plan(t, "app", appInputs(map[string]any{"start_command": ""}), m); !errors.As(err, &inputErrs) || inputErrs[0].Field != "start_command" {
		t.Fatalf("pm2 without a start command: %v", err)
	}
}

func TestAppNodeLineAndToken(t *testing.T) {
	m := newAppMachine()
	in := appInputs(map[string]any{"node_version": "22", "repo": "https://github.com/acme/shop.git", "token": "ghp_secret"})
	p, err := plan(t, "app", in, m)
	if err != nil {
		t.Fatal(err)
	}
	if got := kinds(p); !slices.Equal(got[:3], []StepKind{StepDirEnsure, StepGitCredentials, StepAppNode}) {
		t.Fatalf("kinds %v", got)
	}
	cred := p.Changes[1]
	if cred.Secret != "https://x-access-token:ghp_secret@github.com\n" || strings.Contains(cred.Summary, "ghp_") {
		t.Fatalf("credentials %+v", cred)
	}
	if strings.Contains(p.Hash(), "ghp") || strings.Contains(string(mustJSON(t, p)), "ghp_secret") {
		t.Fatal("the token leaked into the plan")
	}
	// The token reached git on stdin, through bash, not in an argument.
	for _, call := range m.calls {
		if strings.Contains(strings.Join(call, " "), "ghp_secret") {
			t.Fatalf("token in argv: %v", call)
		}
	}
}

func TestApplyDeployRunsAsTheAccountAndUndoRestoresThePreviousCommit(t *testing.T) {
	AppStartWait = 0
	defer func() { AppStartWait = 60 * time.Second }()
	m := newAppMachine()
	m.deployed(t, commitA, appInputs(nil))
	p, err := plan(t, "app", appInputs(nil), m)
	if err != nil {
		t.Fatal(err)
	}
	rec := &recorder{status: 200}
	a := &Applier{Exec: rec, Probe: m}
	var undos []Undo
	for _, c := range p.Changes {
		u, err := a.Apply(context.Background(), c, io.Discard)
		if err != nil {
			t.Fatalf("%s: %v", c.Kind, err)
		}
		undos = append(undos, u)
	}
	for _, argv := range rec.argv {
		if argv[0] != "as:alice" && !(argv[0] == systemctl && argv[2] == "pm2-alice.service") && argv[0] != "get" {
			t.Fatalf("ran as root: %v", argv)
		}
	}
	all := strings.Join(flatten(rec.argv), " ")
	for _, want := range []string{"reset --hard " + commitB, "pm2 start /bin/bash --name shop", "export PORT=3000 && exec npm start", "pm2 save"} {
		if !strings.Contains(all, want) {
			t.Fatalf("missing %q in %s", want, all)
		}
	}
	if undos[0].Kind != undoAppRestore || undos[0].App.FromCommit != commitA {
		t.Fatalf("sync undo %+v", undos[0])
	}
	rec.argv = nil
	if err := a.Revert(context.Background(), undos[0], io.Discard); err != nil {
		t.Fatal(err)
	}
	all = strings.Join(flatten(rec.argv), " ")
	if !strings.Contains(all, "reset --hard "+commitA) || !strings.Contains(all, "npm run build") || !strings.Contains(all, "pm2 start") {
		t.Fatalf("restore: %s", all)
	}
}

func TestAppCheckWaitsThenExplains(t *testing.T) {
	AppStartWait, appCheckInterval = 50*time.Millisecond, 10*time.Millisecond
	defer func() { AppStartWait, appCheckInterval = 60*time.Second, 2*time.Second }()
	a := &Applier{Exec: &downRecorder{}, Probe: newAppMachine()}
	_, err := a.Apply(context.Background(), Change{Kind: StepAppCheck, URL: appURL(3000)}, io.Discard)
	if err == nil || !strings.Contains(err.Error(), "didn't answer") {
		t.Fatalf("%v", err)
	}
}

type downRecorder struct{ recorder }

func (*downRecorder) HTTPStatus(context.Context, string, string, bool) (int, error) {
	return 0, errors.New("connection refused")
}

func TestAppRemoveKeepsFilesUnlessAsked(t *testing.T) {
	m := newAppMachine()
	m.deployed(t, commitA, appInputs(nil))
	p, err := plan(t, "app-remove", map[string]any{"name": "shop"}, m)
	if err != nil || !slices.Equal(kinds(p), []StepKind{StepAppStop, StepFileRemove}) {
		t.Fatalf("%v %v", err, kinds(p))
	}
	p, _ = plan(t, "app-remove", map[string]any{"name": "shop", "delete_files": true}, m)
	if got := kinds(p); got[len(got)-1] != StepAppDeleteFiles {
		t.Fatalf("%v", got)
	}
	if _, err := plan(t, "app-remove", map[string]any{"name": "other"}, m); err == nil {
		t.Fatal("removing an app the panel doesn't have")
	}
}

func TestParseAppStatus(t *testing.T) {
	st := ParseComposePS([]byte(`{"Name":"shop-web-1","Service":"web","State":"running","Publishers":[{"URL":"0.0.0.0","TargetPort":3000,"PublishedPort":3000}]}
{"Name":"shop-db-1","Service":"db","State":"running","Publishers":[{"URL":"127.0.0.1","TargetPort":5432,"PublishedPort":5432}]}`))
	if !st.Running || len(st.Processes) != 2 || len(st.Exposed) != 1 || !strings.Contains(st.Exposed[0], "3000") {
		t.Fatalf("%+v", st)
	}
	if st := ParseComposePS([]byte(`[{"Name":"a","Service":"web","State":"exited"}]`)); st.Running {
		t.Fatal("exited counts as running")
	}
	st = ParsePM2List([]byte("warn\n[{\"name\":\"shop\",\"pm2_env\":{\"status\":\"errored\",\"restart_time\":15}}]"), "shop")
	if st.Running || st.Processes[0].Restarts != 15 {
		t.Fatalf("%+v", st)
	}
}

func flatten(argvs [][]string) []string {
	var out []string
	for _, a := range argvs {
		out = append(out, a...)
	}
	return out
}

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}
