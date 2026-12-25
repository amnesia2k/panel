package recipes

import (
	"context"
	"encoding/base64"
	"errors"
	"io"
	"io/fs"
	"slices"
	"strings"
	"testing"
)

// termMachine is alice's server with the reads the terminal steps use.
type termMachine struct {
	*stepMachine
	procs   []ProcessInfo
	dirs    map[string][]string
	links   map[string]string
	runOut  string
	runErr  error
	ranArgv []string
}

func newTermMachine() *termMachine {
	m := &termMachine{stepMachine: aliceMachine(), dirs: map[string][]string{}, links: map[string]string{}}
	m.files[passwdFile] = "root:x:0:0:root:/root:/bin/bash\nalice:x:1000:1000:Alice:/home/alice:/bin/bash\n"
	m.files[groupFile] = "root:x:0:\nsudo:x:27:alice\nalice:x:1000:\n"
	return m
}

func (m *termMachine) Processes(context.Context) ([]ProcessInfo, error) { return m.procs, nil }
func (m *termMachine) ListDir(_ context.Context, p string) ([]string, error) {
	return m.dirs[p], nil
}
func (m *termMachine) Readlink(_ context.Context, p string) (string, bool, error) {
	t, ok := m.links[p]
	return t, ok, nil
}
func (m *termMachine) RunAsUser(_ context.Context, _ string, _ []string, argv []string, _ []byte) ([]byte, error) {
	m.ranArgv = argv
	return []byte(m.runOut), m.runErr
}

func applyAll(t *testing.T, m Prober, p *Plan) (*asRecorder, []Undo) {
	t.Helper()
	rec := &asRecorder{}
	a := &Applier{Exec: rec, Probe: m}
	var undos []Undo
	for _, c := range p.Changes {
		u, err := a.Apply(context.Background(), c, io.Discard)
		if err != nil {
			t.Fatalf("apply %s: %v", c.Kind, err)
		}
		undos = append(undos, u)
	}
	return rec, undos
}

func ran(rec *asRecorder, want ...string) bool {
	return slices.ContainsFunc(rec.argv, func(a []string) bool { return slices.Equal(a, want) })
}

func TestSetBlockKeepsEverythingElse(t *testing.T) {
	text := "# mine\nalias x=y\n"
	added := SetBlock(text, "editor", "export EDITOR=vim", false)
	if !strings.HasPrefix(added, text+"\n"+blockStart("editor")) || !strings.HasSuffix(added, blockEnd("editor")+"\n") {
		t.Fatalf("added:\n%s", added)
	}
	replaced := SetBlock(added+"# after\n", "editor", "export EDITOR=nano", false)
	if strings.Contains(replaced, "EDITOR=vim") || !strings.Contains(replaced, "EDITOR=nano") || !strings.HasSuffix(replaced, "# after\n") {
		t.Fatalf("replaced:\n%s", replaced)
	}
	if got := SetBlock(replaced, "editor", "", false); got != text+"\n# after\n" {
		t.Fatalf("removed: %q", got)
	}
	if top := SetBlock(text, "zsh", "source x", true); !strings.HasPrefix(top, blockStart("zsh")) || !strings.HasSuffix(top, text) {
		t.Fatalf("top:\n%s", top)
	}
}

func TestUserShellSetsZshAndUndoes(t *testing.T) {
	m := newTermMachine()
	p, err := plan(t, "user-shell", map[string]any{"user": "alice", "shell": "zsh"}, m)
	if err != nil {
		t.Fatal(err)
	}
	kinds := []StepKind{}
	for _, c := range p.Changes {
		kinds = append(kinds, c.Kind)
	}
	if !slices.Equal(kinds, []StepKind{StepAptInstall, StepUserShell, StepUserFile}) {
		t.Fatalf("changes %v", kinds)
	}
	rec, undos := applyAll(t, m, p)
	if !ran(rec, usermod, "--shell", "/usr/bin/zsh", "--", "alice") {
		t.Errorf("ran %v", rec.argv)
	}
	if !strings.Contains(rec.files["/home/alice/.zshrc"], "HISTFILE") {
		t.Errorf(".zshrc %q", rec.files["/home/alice/.zshrc"])
	}
	rec.argv = nil
	a := &Applier{Exec: rec, Probe: m}
	if err := a.Revert(context.Background(), undos[1], io.Discard); err != nil || !ran(rec, usermod, "--shell", "/bin/bash", "--", "alice") {
		t.Fatalf("undo %v, ran %v", err, rec.argv)
	}

	m.files[passwdFile] = strings.Replace(m.files[passwdFile], "/home/alice:/bin/bash", "/home/alice:/bin/zsh", 1)
	m.packages["zsh"] = true
	m.files["/home/alice/.zshrc"] = "# mine\n"
	if p, _ = plan(t, "user-shell", map[string]any{"user": "alice", "shell": "zsh"}, m); len(p.Changes) != 0 {
		t.Fatalf("again: %+v", p.Changes)
	}
}

func TestDefaultEditorSetsBlockGitAndServer(t *testing.T) {
	m := newTermMachine()
	m.packages["vim"] = true
	m.files["/home/alice/.bashrc"] = "# alice's own\n"
	m.links[editorAlternative] = "/bin/nano"
	p, err := plan(t, "default-editor", map[string]any{"user": "alice", "editor": "vim", "system": true}, m)
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Changes) != 3 {
		t.Fatalf("changes %+v", p.Changes)
	}
	rec, undos := applyAll(t, m, p)
	if bashrc := rec.files["/home/alice/.bashrc"]; !strings.HasPrefix(bashrc, "# alice's own\n") || !strings.Contains(bashrc, "export VISUAL=vim") {
		t.Errorf(".bashrc %q", bashrc)
	}
	if !slices.ContainsFunc(rec.as, func(r struct {
		user string
		argv []string
	}) bool {
		return slices.Equal(r.argv, []string{gitBin, "config", "--global", "core.editor", "vim"})
	}) {
		t.Errorf("git not set: %v", rec.as)
	}
	if !ran(rec, updateAlternatives, "--set", "editor", "/usr/bin/vim.basic") {
		t.Errorf("ran %v", rec.argv)
	}
	a := &Applier{Exec: rec, Probe: m}
	if err := a.Revert(context.Background(), undos[2], io.Discard); err != nil || !ran(rec, updateAlternatives, "--set", "editor", "/bin/nano") {
		t.Fatalf("undo %v %v", err, rec.argv)
	}
}

func TestUserRenameMovesAndUndoes(t *testing.T) {
	m := newTermMachine()
	m.files[crontabsDir+"alice"] = "0 * * * * true\n"
	p, err := plan(t, "user-rename", map[string]any{"user": "alice", "name": "ada"}, m)
	if err != nil {
		t.Fatal(err)
	}
	c := p.Changes[0]
	if c.Settings["home"] != "/home/ada" || c.Settings["group"] == "" || c.Settings["cron"] == "" || !strings.Contains(c.Summary, "stays in sudo") {
		t.Fatalf("change %+v", c)
	}
	rec, undos := applyAll(t, m, p)
	want := [][]string{
		{usermod, "--login", "ada", "--home", "/home/ada", "--move-home", "--", "alice"},
		{groupmodBin, "--new-name", "ada", "--", "alice"},
		{mvBin, "--no-target-directory", "--", crontabsDir + "alice", crontabsDir + "ada"},
	}
	if !slices.EqualFunc(rec.argv, want, slices.Equal) {
		t.Fatalf("ran %v", rec.argv)
	}
	// After the rename: the group and the crontab are under the new name.
	m.files[groupFile] = "root:x:0:\nsudo:x:27:ada\nada:x:1000:\n"
	m.files[crontabsDir+"ada"] = "0 * * * * true\n"
	rec.argv = nil
	a := &Applier{Exec: rec, Probe: m}
	if err := a.Revert(context.Background(), undos[0], io.Discard); err != nil {
		t.Fatal(err)
	}
	back := [][]string{
		{mvBin, "--no-target-directory", "--", crontabsDir + "ada", crontabsDir + "alice"},
		{groupmodBin, "--new-name", "alice", "--", "ada"},
		{usermod, "--login", "alice", "--home", "/home/alice", "--move-home", "--", "ada"},
	}
	if !slices.EqualFunc(rec.argv, back, slices.Equal) {
		t.Fatalf("undo ran %v", rec.argv)
	}
}

func TestUserRenameRefusesWhileBusy(t *testing.T) {
	var blocked *BlockedError
	m := newTermMachine()
	m.procs = []ProcessInfo{{PID: 7, User: "alice", Comm: "bash"}}
	if _, err := plan(t, "user-rename", map[string]any{"user": "alice", "name": "ada"}, m); !errors.As(err, &blocked) || !strings.Contains(err.Error(), "bash") {
		t.Fatalf("running: %v", err)
	}
	m = newTermMachine()
	m.dirs[AppsRecord] = []string{"shop.json"}
	m.files[AppRecordPath("shop")] = appRecordContent(AppRecord{Settings: AppSettings{Name: "shop", User: "alice"}})
	if _, err := plan(t, "user-rename", map[string]any{"user": "alice", "name": "ada"}, m); !errors.As(err, &blocked) || !strings.Contains(err.Error(), "shop") {
		t.Fatalf("apps: %v", err)
	}
	m = newTermMachine()
	m.users["bob"] = UserInfo{Exists: true, Home: "/home/bob"}
	var inputErrs InputErrors
	if _, err := plan(t, "user-rename", map[string]any{"user": "alice", "name": "bob"}, m); !errors.As(err, &inputErrs) {
		t.Fatalf("taken: %v", err)
	}
	if _, err := plan(t, "user-rename", map[string]any{"user": "root", "name": "ada"}, m); !errors.As(err, &inputErrs) {
		t.Fatalf("root: %v", err)
	}
}

func TestZshSetupClonesPinnedAndWritesBlock(t *testing.T) {
	m := newTermMachine()
	m.files["/home/alice/.zshrc"] = "# mine\n"
	p, err := plan(t, "zsh-setup", map[string]any{"user": "alice", "theme": "powerlevel10k", "plugins": []any{"syntax-highlighting", "autosuggestions"}}, m)
	if err != nil {
		t.Fatal(err)
	}
	var cloned []string
	for _, c := range p.Changes {
		if c.Kind == StepZshSetup {
			cloned = append(cloned, c.Target)
		}
	}
	if !slices.Equal(cloned, []string{"ohmyzsh", "powerlevel10k", "autosuggestions", "syntax-highlighting"}) {
		t.Fatalf("cloned %v", cloned)
	}
	if !slices.ContainsFunc(p.Warnings, func(w string) bool { return strings.Contains(w, "isn't zsh") }) {
		t.Errorf("no shell warning: %v", p.Warnings)
	}
	rec, _ := applyAll(t, m, p)
	zshrc := rec.files["/home/alice/.zshrc"]
	if !strings.HasPrefix(zshrc, blockStart("zsh")) || !strings.HasSuffix(zshrc, "# mine\n") ||
		!strings.Contains(zshrc, "plugins=(git zsh-autosuggestions zsh-syntax-highlighting)") ||
		!strings.Contains(zshrc, `ZSH_THEME="powerlevel10k/powerlevel10k"`) {
		t.Fatalf(".zshrc:\n%s", zshrc)
	}
	for _, r := range rec.as {
		if r.user != "alice" {
			t.Fatalf("ran as %s: %v", r.user, r.argv)
		}
	}
	if !slices.ContainsFunc(rec.as, func(r struct {
		user string
		argv []string
	}) bool {
		return slices.Contains(r.argv, zshFramework.Commit)
	}) {
		t.Errorf("not reset to the pinned commit: %v", rec.as)
	}
}

func TestProfileBlockQuotesAndRefuses(t *testing.T) {
	body, err := ProfileBlock("bash", "ll=ls -alF\ngs=git status 'short'", "NODE_ENV=production", "~/bin\n/opt/x/bin", "simple")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		`export PATH="$HOME/bin:$PATH"`, `export PATH="/opt/x/bin:$PATH"`, `export NODE_ENV='production'`,
		`alias ll='ls -alF'`, `alias gs='git status '\''short'\'''`, `PS1='\u@\h:\w\$ '`,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("missing %s in\n%s", want, body)
		}
	}
	for _, bad := range []struct{ aliases, env, paths string }{
		{"rm -rf=x", "", ""}, {"", "PATH=/x", ""}, {"", "A=b\nA=c", ""}, {"", "", "/opt/$(id)"}, {"", "", "relative/bin"}, {"", "", "~bob/bin"},
	} {
		if _, err := ProfileBlock("bash", bad.aliases, bad.env, bad.paths, "keep"); err == nil {
			t.Errorf("accepted %+v", bad)
		}
	}
	m := newTermMachine()
	var inputErrs InputErrors
	if _, err := plan(t, "terminal-profile", map[string]any{"user": "alice", "env": "PATH=/x"}, m); !errors.As(err, &inputErrs) {
		t.Fatalf("PATH accepted: %v", err)
	}
}

func TestLoginMessageHidesPartsAndAddsHealth(t *testing.T) {
	m := newTermMachine()
	m.dirs[motdDir] = []string{"00-header", "10-help-text", "50-motd-news"}
	m.modes = map[string]fs.FileMode{}
	for _, p := range m.dirs[motdDir] {
		m.files[motdDir+p] = "#!/bin/sh\n"
		m.modes[motdDir+p] = 0o755
	}
	m.modes[motdDir+"00-header"] = 0o644 // hidden by hand earlier: the form shows it again
	p, err := plan(t, "login-message", map[string]any{"hide": []any{"10-help-text", "50-motd-news"}, "health": true}, m)
	if err != nil {
		t.Fatal(err)
	}
	rec, undos := applyAll(t, m, p)
	for _, want := range [][]string{
		{chmodBin, "0644", "--", motdDir + "10-help-text"},
		{chmodBin, "0644", "--", motdDir + "50-motd-news"},
		{chmodBin, "0755", "--", motdDir + "00-header"},
	} {
		if !ran(rec, want...) {
			t.Errorf("didn't run %v: %v", want, rec.argv)
		}
	}
	if !strings.HasPrefix(rec.files[motdHealth], "#!/bin/sh\n") {
		t.Errorf("health part %q", rec.files[motdHealth])
	}
	a := &Applier{Exec: rec, Probe: m}
	if err := a.Revert(context.Background(), undos[1], io.Discard); err != nil || !ran(rec, chmodBin, "0755", "--", motdDir+"10-help-text") {
		t.Fatalf("undo %v %v", err, rec.argv)
	}
}

func dotfilesListing(entries ...string) string {
	return "0123456789abcdef0123456789abcdef01234567\n" + strings.Join(entries, "\n") + "\n"
}

func b64(s string) string { return base64.StdEncoding.EncodeToString([]byte(s)) }

func TestDotfilesPreviewsEachFile(t *testing.T) {
	m := newTermMachine()
	m.files["/home/alice/.bashrc"] = "old\n"
	m.runOut = dotfilesListing(
		"100644 blob 4\t.bashrc\t"+b64("new\n"),
		"100755 blob 3\t.xinitrc\t"+b64("x\n"),
		"040000 tree -\t.config\t-",
		"100644 blob 9\t.gitignore\t"+b64("*.swp\n"),
		"100644 blob 9\tREADME.md\t"+b64("# hi\n"),
	)
	p, err := plan(t, "dotfiles", map[string]any{"user": "alice", "repo": "https://github.com/alice/dotfiles.git"}, m)
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Changes) != 2 || p.Changes[0].Previous == nil || p.Changes[1].Mode != "0755" || p.Changes[0].Owner != "alice" {
		t.Fatalf("changes %+v", p.Changes)
	}
	if !slices.ContainsFunc(p.Warnings, func(w string) bool { return strings.Contains(w, ".config/") }) {
		t.Errorf("warnings %v", p.Warnings)
	}
	if m.ranArgv[len(m.ranArgv)-1] != "https://github.com/alice/dotfiles.git" {
		t.Errorf("argv %v", m.ranArgv)
	}
	rec, _ := applyAll(t, m, p)
	if rec.files["/home/alice/.bashrc"] != "new\n" {
		t.Errorf(".bashrc %q", rec.files["/home/alice/.bashrc"])
	}

	var blocked *BlockedError
	m.runErr = errors.New("repository not found")
	if _, err := plan(t, "dotfiles", map[string]any{"user": "alice", "repo": "https://github.com/alice/dotfiles.git"}, m); !errors.As(err, &blocked) {
		t.Fatalf("unreadable: %v", err)
	}
}
