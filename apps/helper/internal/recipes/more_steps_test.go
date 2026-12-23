package recipes

import (
	"context"
	"crypto/hmac"
	"crypto/pbkdf2"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"io"
	"slices"
	"strings"
	"testing"
)

// moreMachine adds the probes of the Go, Node, database and SSH port steps.
type moreMachine struct {
	*stepMachine
	dirs  map[string][]string
	sums  map[string]string
	dbs   map[string]bool // "postgres/user/shop"
	ports []int
	conns map[int]int
	noDir map[string]bool
}

func newMoreMachine() *moreMachine {
	m := &moreMachine{stepMachine: newStepMachine(), dirs: map[string][]string{}, sums: map[string]string{},
		dbs: map[string]bool{}, ports: []int{22}, conns: map[int]int{}, noDir: map[string]bool{goRoot: true}}
	m.users["alice"] = UserInfo{Exists: true, Home: "/home/alice", Groups: []string{"alice", "sudo"}}
	return m
}

func (m *moreMachine) ListDir(_ context.Context, p string) ([]string, error) { return m.dirs[p], nil }
func (m *moreMachine) FileSHA256(_ context.Context, p string) (string, bool, error) {
	s, ok := m.sums[p]
	return s, ok, nil
}
func (m *moreMachine) DatabaseHas(_ context.Context, e, k, n string) (bool, error) {
	return m.dbs[e+"/"+k+"/"+n], nil
}
func (m *moreMachine) SSHPorts(context.Context) ([]int, error) { return m.ports, nil }
func (m *moreMachine) SSHConnectionsOnPort(_ context.Context, p int) (int, error) {
	return m.conns[p], nil
}
func (m *moreMachine) DirExists(_ context.Context, p string) (bool, error) { return !m.noDir[p], nil }

func kinds(p *Plan) []StepKind {
	var out []StepKind
	for _, c := range p.Changes {
		out = append(out, c.Kind)
	}
	return out
}

func TestAutoSwapSize(t *testing.T) {
	for mem, want := range map[int64]int{
		512 << 20: 1024, 1 << 30: 2048, 2 << 30: 4096, 4 << 30: 4096, 1500 << 20: 3072, 0: 1024,
	} {
		if got := AutoSwapMiB(mem); got != want {
			t.Errorf("%d MiB of memory: %d MiB of swap, want %d", mem>>20, got, want)
		}
	}
	if got := ParseMemTotal([]byte("MemTotal:        2013800 kB\nMemFree: 1 kB\n")); got != 2013800<<10 {
		t.Errorf("MemTotal: %d", got)
	}
}

func TestGoPlanAndApply(t *testing.T) {
	m := newMoreMachine()
	p, err := plan(t, "go", nil, m)
	if err != nil {
		t.Fatal(err)
	}
	if got := kinds(p); !slices.Equal(got, []StepKind{StepAptInstall, StepGoInstall, StepFileWrite}) {
		t.Fatalf("fresh: %v", got)
	}
	m.files[goRoot+"/VERSION"] = "go1.27.5\ntime 2026-12-01\n"
	m.files[goProfile] = p.Changes[2].Content
	m.packages["ca-certificates"] = true
	if p, _ := plan(t, "go", nil, m); p.State() != StateDone {
		t.Fatalf("installed: %v", kinds(p))
	}
	p, _ = plan(t, "go", map[string]any{"version": "1.26.12"}, m)
	if len(p.Changes) != 1 || p.Changes[0].FromVersion != "1.27.5" {
		t.Fatalf("replace: %+v", p.Changes)
	}

	rec := &recorder{}
	a := &Applier{Exec: rec, Probe: m}
	undo, err := a.Apply(context.Background(), p.Changes[0], io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if len(rec.argv) != 3 || rec.argv[0][0] != "download" || !strings.Contains(rec.argv[0][1], "go1.26.12.linux-") ||
		rec.argv[1][0] != mvBin || rec.argv[2][0] != tarBin || undo.Backup != "/job/go" {
		t.Fatalf("ran %v, undo %+v", rec.argv, undo)
	}
	rec.argv = nil
	if err := a.Revert(context.Background(), undo, io.Discard); err != nil || len(rec.argv) != 2 || rec.argv[1][0] != mvBin {
		t.Fatalf("revert: %v %v", err, rec.argv)
	}
}

func TestGoRefusesAnUnknownFolder(t *testing.T) {
	m := newMoreMachine()
	m.noDir = map[string]bool{}
	var blocked *BlockedError
	if _, err := plan(t, "go", nil, m); !errors.As(err, &blocked) {
		t.Fatalf("a /usr/local/go without VERSION must block: %v", err)
	}
}

func TestNodePlanAndApply(t *testing.T) {
	m := newMoreMachine()
	m.files["/home/alice/.bashrc"] = "# ~/.bashrc\n"
	p, err := plan(t, "node", map[string]any{"user": "alice"}, m)
	if err != nil {
		t.Fatal(err)
	}
	want := []StepKind{StepAptInstall, StepNvmInstall, StepFileWrite, StepNodeInstall}
	if got := kinds(p); !slices.Equal(got, want) {
		t.Fatalf("fresh: %v", got)
	}
	if rc := p.Changes[2]; rc.Owner != "alice" || !strings.HasPrefix(rc.Content, "# ~/.bashrc\n\nexport NVM_DIR") {
		t.Fatalf("bashrc: %+v", rc)
	}
	if _, err := plan(t, "node", map[string]any{"user": "root"}, m); !isFieldError(err, "user") {
		t.Fatalf("root: %v", err)
	}

	rec := &recorder{}
	a := &Applier{Exec: rec, Probe: m}
	if _, err := a.Apply(context.Background(), p.Changes[1], io.Discard); err != nil || len(rec.files) != 3 ||
		rec.files["/home/alice/.nvm/nvm.sh"] != nvmSh {
		t.Fatalf("nvm: %v %v", err, len(rec.files))
	}
	undo, err := a.Apply(context.Background(), p.Changes[3], io.Discard)
	if err != nil || len(rec.argv) != 1 || rec.argv[0][0] != "as:alice" || !strings.Contains(rec.argv[0][3], "nvm install 26") {
		t.Fatalf("node: %v %v", err, rec.argv)
	}
	if undo.Kind != undoNodeRemove || undo.User != "alice" {
		t.Fatalf("undo: %+v", undo)
	}

	// Installed: our nvm, the line, the default.
	m.sums["/home/alice/.nvm/nvm.sh"] = nvmShSHA256
	m.files["/home/alice/.bashrc"] = p.Changes[2].Content
	m.dirs["/home/alice/.nvm/versions/node"] = []string{"v26.15.1"}
	m.files["/home/alice/.nvm/alias/default"] = "26"
	m.packages["curl"], m.packages["ca-certificates"] = true, true
	if p, _ := plan(t, "node", map[string]any{"user": "alice"}, m); p.State() != StateDone {
		t.Fatalf("installed: %v", kinds(p))
	}
}

func TestNodeUndoOnlyRemovesWhatItInstalled(t *testing.T) {
	rec := &recorder{}
	a := &Applier{Exec: rec, Probe: newMoreMachine()}
	prev := "22"
	err := a.Revert(context.Background(), Undo{Kind: undoNodeRemove, User: "alice", Path: "/home/alice/.nvm",
		Packages: []string{"v26.15.1"}, Previous: &prev}, io.Discard)
	if err != nil || len(rec.argv) != 1 || rec.argv[0][0] != "as:alice" || rec.argv[0][len(rec.argv[0])-1] != "/home/alice/.nvm/versions/node/v26.15.1" {
		t.Fatalf("%v %v", err, rec.argv)
	}
	if rec.files["/home/alice/.nvm/alias/default"] != "22" {
		t.Fatalf("default not restored: %v", rec.files)
	}
	for _, bad := range []Undo{
		{Kind: undoNodeRemove, User: "alice", Path: "/home/alice/.nvm", Packages: []string{"../../.ssh"}},
		{Kind: undoNvmRemove, User: "alice", Path: "/home/alice"},
	} {
		if err := a.Revert(context.Background(), bad, io.Discard); err == nil {
			t.Errorf("%+v was accepted", bad)
		}
	}
}

func TestPM2Plan(t *testing.T) {
	m := newMoreMachine()
	var blocked *BlockedError
	if _, err := plan(t, "pm2", map[string]any{"user": "alice"}, m); !errors.As(err, &blocked) {
		t.Fatalf("PM2 without Node must block: %v", err)
	}
	m.files["/home/alice/.nvm/alias/default"] = "26"
	m.dirs["/home/alice/.nvm/versions/node"] = []string{"v26.2.0", "v26.15.1", "v24.1.0"}
	p, err := plan(t, "pm2", map[string]any{"user": "alice"}, m)
	if err != nil {
		t.Fatal(err)
	}
	if got := kinds(p); !slices.Equal(got, []StepKind{StepPM2Install, StepFileWrite, StepServiceEnable}) {
		t.Fatalf("kinds: %v", got)
	}
	unit := p.Changes[1].Content
	for _, want := range []string{"User=alice", "ExecStart=/home/alice/.nvm/nvm-exec pm2 resurrect", "NODE_VERSION=default"} {
		if !strings.Contains(unit, want) {
			t.Errorf("unit lacks %q:\n%s", want, unit)
		}
	}
	if p.Changes[2].Unit != "pm2-alice.service" || p.Changes[1].Path != "/etc/systemd/system/pm2-alice.service" {
		t.Fatalf("unit: %+v", p.Changes[1:])
	}
	m.files["/home/alice/.nvm/versions/node/v26.15.1/lib/node_modules/pm2/package.json"] = `{"version":"7.1.4"}`
	if p, _ := plan(t, "pm2", map[string]any{"user": "alice"}, m); slices.Contains(kinds(p), StepPM2Install) {
		t.Fatal("PM2 in the newest v26 must count as installed")
	}
}

func TestDatabasePlansNeverCarryThePassword(t *testing.T) {
	m := newMoreMachine()
	in := map[string]any{"database": "shop", "user": "shop", "password": "correct horse battery"}
	var blocked *BlockedError
	if _, err := plan(t, "postgres-database", in, m); !errors.As(err, &blocked) {
		t.Fatalf("no PostgreSQL must block: %v", err)
	}
	m.packages["postgresql"], m.packages["mariadb-server"] = true, true
	for _, id := range []string{"postgres-database", "mariadb-database"} {
		p, err := plan(t, id, in, m)
		if err != nil {
			t.Fatal(err)
		}
		c := p.Changes[0]
		if !c.NewUser || !c.NewDatabase || c.Secret != "correct horse battery" {
			t.Fatalf("%s: %+v", id, c)
		}
		other, _ := plan(t, id, map[string]any{"database": "shop", "user": "shop", "password": "another password!"}, m)
		if other.Hash() != p.Hash() {
			t.Errorf("%s: the password changes the plan's hash", id)
		}
		rec := &recorder{}
		a := &Applier{Exec: rec, Probe: m}
		undo, err := a.Apply(context.Background(), c, io.Discard)
		if err != nil || undo.Kind != undoNone {
			t.Fatalf("%s: %v %+v", id, err, undo)
		}
		if len(rec.stdin) != 1 || strings.Contains(rec.stdin[0], "correct horse") || strings.Contains(strings.Join(rec.argv[0], " "), "correct horse") {
			t.Fatalf("%s: the password reached the client: %q %v", id, rec.stdin, rec.argv)
		}
		if id == "postgres-database" && (rec.argv[0][0] != "as:postgres" || !strings.Contains(rec.stdin[0], "SCRAM-SHA-256$4096:")) {
			t.Fatalf("postgres: %v %q", rec.argv, rec.stdin)
		}
	}
	m.dbs["postgres/user/shop"] = true
	p, err := plan(t, "postgres-database", map[string]any{"database": "shop", "user": "shop"}, m)
	if err != nil || len(p.Changes) != 1 || p.Changes[0].NewUser || p.Changes[0].Secret != "" {
		t.Fatalf("existing account needs no password: %+v %v", p, err)
	}
	if _, err := plan(t, "mariadb-database", map[string]any{"database": "shop", "user": "shop", "password": "pässwörd-pässwörd"}, m); !isFieldError(err, "password") {
		t.Fatalf("non-ASCII password: %v", err)
	}
}

func TestPasswordHashes(t *testing.T) {
	if got := mysqlNativeHash("password"); got != "*2470C0C06DEE42FD1618BB99005ADCA2EC9D1E19" {
		t.Errorf("mysql_native_password: %s", got)
	}
	v, err := scramSHA256("pencil")
	if err != nil {
		t.Fatal(err)
	}
	// Recompute StoredKey from the salt in the verifier.
	var iter int
	var salt, stored, server string
	head, keys, _ := strings.Cut(strings.TrimPrefix(v, "SCRAM-SHA-256$"), "$")
	it, s, _ := strings.Cut(head, ":")
	stored, server, _ = strings.Cut(keys, ":")
	salt = s
	if it != "4096" || server == "" {
		t.Fatalf("verifier %s", v)
	}
	iter = 4096
	rawSalt, _ := base64.StdEncoding.DecodeString(salt)
	salted, _ := pbkdf2.Key(sha256.New, "pencil", rawSalt, iter, 32)
	mac := hmac.New(sha256.New, salted)
	mac.Write([]byte("Client Key"))
	sum := sha256.Sum256(mac.Sum(nil))
	if base64.StdEncoding.EncodeToString(sum[:]) != stored {
		t.Fatal("StoredKey doesn't match")
	}
}

func TestSSHPortInTwoSteps(t *testing.T) {
	m := newMoreMachine()
	m.fw = FirewallState{Installed: true, Active: true, Rules: []string{"limit 22/tcp", "allow 8443/tcp"}}
	in := map[string]any{"port": float64(2222)}
	p, err := plan(t, "ssh-port", in, m)
	if err != nil {
		t.Fatal(err)
	}
	if got := kinds(p); !slices.Equal(got, []StepKind{StepFirewallLimit, StepFileWrite, StepServiceReload}) {
		t.Fatalf("add: %v", got)
	}
	if !strings.HasSuffix(p.Changes[1].Content, "Port 22\nPort 2222\nLogLevel VERBOSE\n") {
		t.Fatalf("content: %q", p.Changes[1].Content)
	}
	m.enabled[sshSocket] = true
	if p, _ := plan(t, "ssh-port", in, m); kinds(p)[2] != StepSSHSocketRestart {
		t.Fatalf("socket-activated: %v", kinds(p))
	}

	closeOld := map[string]any{"port": float64(2222), "close_old": true}
	var blocked *BlockedError
	if _, err := plan(t, "ssh-port", closeOld, m); !errors.As(err, &blocked) {
		t.Fatalf("closing before 2222 listens must block: %v", err)
	}
	m.ports = []int{22, 2222}
	if _, err := plan(t, "ssh-port", closeOld, m); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "Nobody") {
		t.Fatalf("closing before a login through 2222 must block: %v", err)
	}
	m.conns[2222] = 1
	m.files["/etc/ssh/sshd_config"] = "Include /etc/ssh/sshd_config.d/*.conf\nPort 22\n"
	if _, err := plan(t, "ssh-port", closeOld, m); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "sshd_config sets Port") {
		t.Fatalf("Port in sshd_config must block: %v", err)
	}
	m.files["/etc/ssh/sshd_config"] = "#Port 22\n"
	m.fw.Rules = append(m.fw.Rules, "limit 2222/tcp")
	p, err = plan(t, "ssh-port", closeOld, m)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(p.Changes[0].Content, "\nPort 2222\nLogLevel VERBOSE\n") || strings.Contains(p.Changes[0].Content, "Port 22\n") {
		t.Fatalf("close: %q", p.Changes[0].Content)
	}
	if _, err := plan(t, "ssh-port", map[string]any{"port": float64(8443)}, m); !isFieldError(err, "port") {
		t.Fatalf("the panel's port: %v", err)
	}
}

func TestSSHLogParsers(t *testing.T) {
	log := []byte("Connection from 203.0.113.9 port 50122 on 10.0.0.5 port 2222 rdomain \"\"\n" +
		"Connection from 203.0.113.9 port 50123 on 10.0.0.5 port 22\n" +
		"Accepted publickey for alice from 203.0.113.9 port 50122 ssh2\n")
	if CountConnectionsOnPort(log, 2222) != 1 || CountConnectionsOnPort(log, 22) != 1 || CountConnectionsOnPort(log, 50122) != 0 {
		t.Error("connection counts")
	}
	if got := ParseConfigPorts([]byte("# Port 1\nport 22\nPort 2222\nMatch User x\nPort 3\n")); !slices.Equal(got, []int{22, 2222}) {
		t.Errorf("config ports: %v", got)
	}
}

func TestRunAsRefusesRoot(t *testing.T) {
	if err := (SystemExecutor{}).RunAs(context.Background(), "root", []string{"/bin/true"}, nil, io.Discard); err == nil {
		t.Fatal("RunAs root was accepted")
	}
}
