package recipes

import (
	"context"
	"errors"
	"io/fs"
	"strings"
	"testing"
	"time"
)

type fakeProber struct {
	BaseProber
	packages map[string]bool
	zone     string
	files    map[string]string
	modes    map[string]fs.FileMode
	enabled  map[string]bool
}

func (f *fakeProber) InstalledPackages(context.Context) (map[string]bool, error) {
	return f.packages, nil
}
func (f *fakeProber) Timezone(context.Context) (string, error) { return f.zone, nil }
func (f *fakeProber) ReadFile(_ context.Context, path string) ([]byte, fs.FileMode, bool, error) {
	c, ok := f.files[path]
	if !ok {
		return nil, 0, false, nil
	}
	mode := f.modes[path]
	if mode == 0 {
		mode = 0o644
	}
	return []byte(c), mode, true, nil
}
func (f *fakeProber) UnitEnabled(_ context.Context, unit string) (bool, error) {
	return f.enabled[unit], nil
}

func emptyMachine() *fakeProber {
	return &fakeProber{packages: map[string]bool{}, zone: "Europe/London", files: map[string]string{}, enabled: map[string]bool{}}
}

func TestCatalogLoadsAndEveryRecipePlans(t *testing.T) {
	c, err := LoadCatalog()
	if err != nil {
		t.Fatal(err)
	}
	if len(c.All()) == 0 {
		t.Fatal("empty catalog")
	}
	// Inputs for the recipes that have no defaults for everything.
	given := map[string]map[string]any{
		"admin-user":         {"username": "alice", "password": "correct horse battery"},
		"hostname":           {"hostname": "web-1"},
		"docker-access":      {"username": "alice"},
		"node":               {"user": "alice"},
		"pm2":                {"user": "alice"},
		"ssh-port":           {"port": float64(2222)},
		"postgres-database":  {"database": "shop", "user": "shop", "password": "correct horse battery"},
		"mariadb-database":   {"database": "shop", "user": "shop", "password": "correct horse battery"},
		"site":               {"domain": "app.example.com", "https": false},
		"site-remove":        {"domain": "app.example.com"},
		"tool":               {"tool": "htop"},
		"tool-remove":        {"tool": "htop"},
		"git-config":         {"user": "alice", "name": "Alice", "email": "alice@example.com"},
		"tmux-config":        {"user": "alice"},
		"vim-config":         {"user": "alice"},
		"neovim-release":     {},
		"nvim-config":        {"user": "alice"},
		"user-shell":         {"user": "alice"},
		"default-editor":     {"user": "alice"},
		"user-rename":        {"user": "alice", "name": "ada"},
		"zsh-setup":          {"user": "alice"},
		"terminal-profile":   {"user": "alice", "aliases": "ll=ls -alF"},
		"mongodb":            {"admin_user": "admin", "admin_password": "correct horse battery"},
		"mongodb-database":   {"database": "shop", "user": "shop", "password": "correct horse battery", "admin_password": "another horse battery"},
		"redis-user":         {"user": "shop", "password": "correct horse battery"},
		"ssh-key-add":        {"username": "alice", "key": laptopKey},
		"ssh-password-login": {"username": "alice", "mode": "allowed"},
	}
	m := emptyMachine()
	// The database recipes need their server; pm2 needs Node.
	m.packages["postgresql"] = true
	m.packages["mariadb-server"] = true
	m.packages["mongodb-org-server"] = true // for mongodb-database; mongodb itself plans its own install below
	m.packages["redis-server"] = true
	m.packages["nginx"] = true
	m.packages["git"] = true // git-config sets git's settings
	m.files["/home/alice/.nvm/alias/default"] = "26"
	for _, r := range c.All() {
		if r.ID == "app" || r.ID == "app-remove" || r.ID == "site-renew" || r.ID == "dotfiles" || r.ID == "htop-config" || r.ID == "panel-domain" ||
			r.ID == "mongodb" || r.ID == "mysql" || r.ID == "mysql-database" || r.ID == "valkey" ||
			r.ID == "database-container" || r.ID == "database-container-remove" || r.ID == "ssh-key-remove" ||
			vendorEngines[r.ID].Title != "" {
			// They need an app or a site first (app_test.go, site_test.go),
			// a repository to read (terminal_test.go), an htoprc htop wrote
			// (htop_test.go), or a domain pointing here (panel_domain_test.go).
			// MongoDB, MySQL and Valkey are planned per distribution in
			// database_engines_test.go (this machine is Debian 12, with
			// MariaDB, which MySQL can't sit next to). The database
			// containers need Docker (database_container_test.go). Removing
			// a key needs one to remove (ssh_access_test.go). The vendors'
			// engines are planned per distribution, memory and processor in
			// vendor_engines_test.go.
			continue
		}
		plan, err := MakePlan(context.Background(), r, given[r.ID], &catalogMachine{m})
		if err != nil {
			t.Errorf("%s: %v", r.ID, err)
			continue
		}
		// Partial: a guard that passes, or alice already existing, counts
		// as already done.
		// Deleting a site that doesn't exist, or removing a tool that isn't
		// installed, rightly has nothing to do.
		if st := plan.State(); st != StateTodo && st != StatePartial && r.ID != "site-remove" && r.ID != "tool-remove" {
			t.Errorf("%s on an empty machine: state %s, want todo or partial", r.ID, st)
		}
	}
}

// catalogMachine is a fresh server with one person's account (alice, not
// yet in any admin group) and pending updates.
type catalogMachine struct{ *fakeProber }

func (catalogMachine) User(_ context.Context, name string) (UserInfo, error) {
	if name == "alice" {
		return UserInfo{Exists: true, Home: "/home/alice", Groups: []string{"alice"}}, nil
	}
	return UserInfo{}, nil
}
func (catalogMachine) AdminUsers(context.Context) ([]string, error) { return []string{"alice"}, nil }
func (catalogMachine) DirExists(_ context.Context, p string) (bool, error) {
	return p != goRoot && p != nvimRoot, nil
}
func (catalogMachine) ListDir(_ context.Context, p string) ([]string, error) {
	if p == "/home/alice/.nvm/versions/node" {
		return []string{"v26.15.1"}, nil
	}
	return nil, nil
}
func (catalogMachine) Upgradable(context.Context) ([]string, time.Duration, error) {
	return []string{"openssl"}, time.Hour, nil
}

func TestPlanIsDoneOnceApplied(t *testing.T) {
	c, _ := LoadCatalog()
	r, _ := c.Get("unattended-upgrades")
	m := emptyMachine()
	plan, err := MakePlan(context.Background(), r, nil, m)
	if err != nil {
		t.Fatal(err)
	}
	// Pretend to apply every change, then plan again.
	for _, ch := range plan.Changes {
		switch ch.Kind {
		case StepAptInstall:
			for _, p := range ch.Packages {
				m.packages[p] = true
			}
		case StepFileWrite:
			m.files[ch.Path] = ch.Content
		case StepServiceEnable:
			m.enabled[ch.Unit] = true
		}
	}
	again, err := MakePlan(context.Background(), r, nil, m)
	if err != nil {
		t.Fatal(err)
	}
	if again.State() != StateDone {
		t.Fatalf("after applying: %s, changes %+v", again.State(), again.Changes)
	}
}

func TestPlanPartialAndFileDiff(t *testing.T) {
	c, _ := LoadCatalog()
	r, _ := c.Get("unattended-upgrades")
	m := emptyMachine()
	m.packages["unattended-upgrades"] = true
	m.files["/etc/apt/apt.conf.d/52panel-unattended-upgrades"] = "old\n"
	plan, err := MakePlan(context.Background(), r, map[string]any{"auto_reboot": true}, m)
	if err != nil {
		t.Fatal(err)
	}
	if plan.State() != StatePartial {
		t.Fatalf("state %s", plan.State())
	}
	var file *Change
	for i := range plan.Changes {
		if plan.Changes[i].Kind == StepFileWrite {
			file = &plan.Changes[i]
		}
	}
	if file == nil || file.Previous == nil || *file.Previous != "old\n" || !strings.HasPrefix(file.Summary, "Update") {
		t.Fatalf("file change %+v", file)
	}
	wantLines := []string{
		`// Managed by Panel (recipe "unattended-upgrades").`,
		`Unattended-Upgrade::Automatic-Reboot "true";`,
		`Unattended-Upgrade::Automatic-Reboot-Time "04:00";`,
	}
	for _, w := range wantLines {
		if !strings.Contains(file.Content, w) {
			t.Errorf("content lacks %q:\n%s", w, file.Content)
		}
	}
}

func TestPlanChoicesPackagesAndTimezone(t *testing.T) {
	c, _ := LoadCatalog()
	ess, _ := c.Get("essentials")
	m := emptyMachine()
	m.packages["git"] = true
	plan, err := MakePlan(context.Background(), ess, map[string]any{"extras": []any{"jq", "tmux", "neovim"}}, m)
	if err != nil {
		t.Fatal(err)
	}
	got := []string{}
	for _, ch := range plan.Changes {
		got = append(got, ch.Packages...)
	}
	if strings.Join(got, ",") != "ca-certificates,curl,unzip,jq,tmux,neovim" {
		t.Fatalf("packages %v", got)
	}

	tz, _ := c.Get("timezone")
	m.zone = "Etc/UTC"
	plan, _ = MakePlan(context.Background(), tz, map[string]any{"timezone": "Africa/Lagos"}, m)
	if len(plan.Changes) != 2 || plan.Changes[0].Kind != StepAptInstall || plan.State() != StateTodo {
		t.Fatalf("no tzdata: %+v", plan.Changes)
	}
	m.packages["tzdata"] = true
	if plan, _ = MakePlan(context.Background(), tz, map[string]any{"timezone": "Africa/Lagos"}, m); len(plan.Changes) != 1 {
		t.Fatalf("with tzdata: %+v", plan.Changes)
	}
	m.zone = "Africa/Lagos"
	plan, _ = MakePlan(context.Background(), tz, map[string]any{"timezone": "Africa/Lagos"}, m)
	if plan.State() != StateDone {
		t.Fatalf("same zone: %s", plan.State())
	}
	m.zone = "Etc/UTC"
	if plan, _ = MakePlan(context.Background(), tz, nil, m); plan.State() != StateDone {
		t.Fatalf("UTC vs Etc/UTC: %s", plan.State())
	}
}

func TestResolveInputsReportsEveryField(t *testing.T) {
	c, _ := LoadCatalog()
	r, _ := c.Get("unattended-upgrades")
	_, err := r.ResolveInputs(map[string]any{"auto_reboot": "yes", "reboot_time": "06:00", "bogus": 1})
	var ie InputErrors
	if !errors.As(err, &ie) || len(ie) != 3 {
		t.Fatalf("got %v", err)
	}
	if ie[0].Field != "auto_reboot" || ie[1].Field != "bogus" || ie[2].Field != "reboot_time" {
		t.Fatalf("fields %+v", ie)
	}
}

func TestInputTypes(t *testing.T) {
	cases := []struct {
		in  Input
		raw any
		ok  bool
	}{
		{Input{Type: InputHostname}, "web-1.example.com", true},
		{Input{Type: InputHostname}, "-bad", false},
		{Input{Type: InputHostname}, "a b", false},
		{Input{Type: InputUsername}, "deploy", true},
		{Input{Type: InputUsername}, "Root", false},
		{Input{Type: InputUsername}, "a;rm", false},
		{Input{Type: InputTimezone}, "America/Argentina/Buenos_Aires", true},
		{Input{Type: InputTimezone}, "../../etc/passwd", false},
		{Input{Type: InputTimezone}, "Mars/Base", false},
		{Input{Type: InputTimezone}, "Local", false},
		{Input{Type: InputPort}, float64(2222), true},
		{Input{Type: InputPort}, float64(70000), false},
		{Input{Type: InputPort}, 22.5, false},
		{Input{Type: InputBool}, "true", false},
		{Input{Type: InputChoices, Options: []string{"a1", "b1"}}, []any{"a1", "a1"}, false},
	}
	for _, tc := range cases {
		_, err := tc.in.Coerce(tc.raw)
		if (err == nil) != tc.ok {
			t.Errorf("%s %v: err %v, want ok=%v", tc.in.Type, tc.raw, err, tc.ok)
		}
	}
}

func TestParseRejects(t *testing.T) {
	base := "id: demo\ntitle: Demo\ngroup: base\n"
	cases := map[string]string{
		"unknown field":         base + "steps:\n  - kind: apt.install\n    packages: [git]\n    sudo: true\n",
		"field of another kind": base + "steps:\n  - kind: apt.install\n    packages: [git]\n    unit: x.service\n",
		"unknown kind":          base + "steps:\n  - kind: shell.run\n",
		"path outside list":     base + "steps:\n  - kind: file.write\n    path: /etc/passwd\n    content: x\n",
		"path traversal":        base + "steps:\n  - kind: file.write\n    path: /etc/sysctl.d/../passwd\n    content: x\n",
		"path from input":       base + "inputs:\n  - {name: p, label: P, type: username}\nsteps:\n  - kind: file.write\n    path: /etc/sysctl.d/{{ p }}\n    content: x\n",
		"undeclared input":      base + "steps:\n  - kind: file.write\n    path: /etc/sysctl.d/x.conf\n    content: \"a={{ nope }}\"\n",
		"malformed braces":      base + "steps:\n  - kind: file.write\n    path: /etc/sysctl.d/x.conf\n    content: \"a={{ 1 }}\"\n",
		"bad package":           base + "steps:\n  - kind: apt.install\n    packages: [\"git; rm\"]\n",
		"bad default":           base + "inputs:\n  - {name: p, label: P, type: port, default: 0}\nsteps:\n  - kind: apt.install\n    packages: [git]\n",
		"when not bool":         base + "inputs:\n  - {name: p, label: P, type: port}\nsteps:\n  - kind: apt.install\n    when: p\n    packages: [git]\n",
		"no steps":              base,
	}
	for name, src := range cases {
		if _, err := Parse([]byte(src)); err == nil {
			t.Errorf("%s: parsed", name)
		}
	}
}

func TestRenderRejectsUnsafeValues(t *testing.T) {
	for _, v := range []string{"a;b", "a\nb", "$(id)", "`id`", `a"b`, "a'b", `a\b`, "{x}", "a#b"} {
		if _, err := Render("x={{ v }}", Values{"v": v}); !errors.Is(err, ErrUnsafeValue) {
			t.Errorf("%q: %v", v, err)
		}
	}
	if _, err := Render("{{ v }}", Values{"v": []string{"a"}}); err == nil {
		t.Error("list rendered")
	}
	if _, err := Render("{{ missing }}", Values{}); err == nil {
		t.Error("missing value rendered")
	}
	out, err := Render("a={{v}} b={{  v  }}", Values{"v": 7})
	if err != nil || out != "a=7 b=7" {
		t.Fatalf("%q %v", out, err)
	}
}

// FuzzRender: whatever the value, rendering either refuses it or inserts it
// verbatim, and a successful render never contains an unsafe character the
// template didn't already have.
func FuzzRender(f *testing.F) {
	for _, seed := range []string{"deploy", "a;b", "\x00", "{{ v }}", "é", "\xff", "line\nbreak"} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, v string) {
		out, err := Render("key = {{ v }}", Values{"v": v})
		if err != nil {
			return
		}
		if out != "key = "+v {
			t.Fatalf("value rewritten: %q", out)
		}
		if strings.ContainsAny(v, unsafeChars+"\n\r\x00") {
			t.Fatalf("unsafe value accepted: %q", v)
		}
	})
}

// FuzzParse: no recipe text makes the loader panic.
func FuzzParse(f *testing.F) {
	for _, r := range []string{"id: x\n", "steps: [{kind: apt.install, packages: [git]}]", ":\n- {"} {
		f.Add(r)
	}
	f.Fuzz(func(_ *testing.T, src string) {
		_, _ = Parse([]byte(src))
	})
}

func TestProbeParsers(t *testing.T) {
	got := ParseDpkgStatus([]byte("git install ok installed\nvim deinstall ok config-files\ncurl install ok half-configured\n"))
	if !got["git"] || got["vim"] || got["curl"] {
		t.Fatalf("%v", got)
	}
	for link, want := range map[string]string{
		"/usr/share/zoneinfo/Africa/Lagos":       "Africa/Lagos",
		"../usr/share/zoneinfo/Etc/UTC":          "Etc/UTC",
		"/usr/share/zoneinfo/posix/Europe/Paris": "Europe/Paris",
		"/somewhere/else":                        "",
	} {
		if z := ZoneFromLink(link); z != want {
			t.Errorf("%s: %q", link, z)
		}
	}
}
