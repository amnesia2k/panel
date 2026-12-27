package recipes

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"slices"
	"strings"
	"testing"
)

// engineMachine is a server of a given distribution with the probes the
// Phase 7.2 database steps read.
type engineMachine struct {
	*fakeProber
	os  OSRelease
	dbs map[string]bool // "redis/user/shop"
}

func newEngineMachine(id, codename string) *engineMachine {
	return &engineMachine{fakeProber: emptyMachine(), os: OSRelease{ID: id, Codename: codename, Pretty: id + " " + codename}, dbs: map[string]bool{}}
}

func (m *engineMachine) OS(context.Context) (OSRelease, error) { return m.os, nil }
func (m *engineMachine) DatabaseHas(_ context.Context, e, k, n string) (bool, error) {
	return m.dbs[e+"/"+k+"/"+n], nil
}

// echoExec prints what a client would: the script it was given (so the
// tests see whether a secret would reach the log) and canned replies.
type echoExec struct {
	recorder
	replies map[string]string // first argv words after the binary → output
	fail    map[string]error
}

func (e *echoExec) key(argv []string) string { return strings.Join(argv[1:], " ") }

func (e *echoExec) Run(ctx context.Context, argv []string, out io.Writer) error {
	_ = e.recorder.Run(ctx, argv, out)
	for k, v := range e.replies {
		if strings.HasSuffix(e.key(argv), k) {
			_, _ = io.WriteString(out, v)
		}
	}
	return e.fail[e.key(argv)]
}

func (e *echoExec) RunInput(ctx context.Context, argv []string, stdin []byte, out io.Writer) error {
	_ = e.recorder.RunInput(ctx, argv, stdin, out)
	_, _ = out.Write(stdin)
	if r, ok := e.replies["stdin"]; ok {
		_, _ = io.WriteString(out, r)
	}
	return e.fail["stdin"]
}

func withArch(t *testing.T, arch string) {
	t.Helper()
	old := hostArch
	hostArch = arch
	t.Cleanup(func() { hostArch = old })
}

const mongoPassword = "correct horse battery"

// mongoParams decodes the values a mongosh script was given on stdin.
func mongoParams(t *testing.T, stdin string) map[string]string {
	t.Helper()
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(stdin))
	if err != nil {
		t.Fatal(err)
	}
	var p map[string]string
	if err := json.Unmarshal(raw, &p); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestMongoDBRepositoryFollowsWhatMongoDBPublishes(t *testing.T) {
	for _, tc := range []struct {
		id, codename, arch string
		ok                 bool
	}{
		{"ubuntu", "noble", "amd64", true},
		{"ubuntu", "jammy", "arm64", true},
		{"debian", "bookworm", "amd64", true},
		{"debian", "trixie", "amd64", true},
		{"debian", "bookworm", "arm64", false},
		{"ubuntu", "focal", "amd64", false},
	} {
		withArch(t, tc.arch)
		m := newEngineMachine(tc.id, tc.codename)
		p, err := plan(t, "mongodb", map[string]any{"admin_user": "admin", "admin_password": mongoPassword}, m)
		var blocked *BlockedError
		if !tc.ok {
			if !errors.As(err, &blocked) {
				t.Errorf("%s %s %s: want blocked, got %v", tc.id, tc.codename, tc.arch, err)
			}
			continue
		}
		if err != nil {
			t.Fatalf("%s %s %s: %v", tc.id, tc.codename, tc.arch, err)
		}
		want := []StepKind{StepFileWrite, StepFileWrite, StepAptInstall, StepMongoAdmin, StepFileWrite, StepServiceReconfigure, StepServiceEnable}
		if got := kinds(p); !slices.Equal(got, want) {
			t.Fatalf("%s %s: %v", tc.id, tc.codename, got)
		}
		component := map[string]string{"debian": "main", "ubuntu": "multiverse"}[tc.id]
		sources := p.Changes[1].Content
		if !strings.Contains(sources, "Suites: "+tc.codename+"/mongodb-org/9.0\n") || !strings.Contains(sources, "Components: "+component+"\n") ||
			!strings.Contains(sources, "Signed-By: /etc/apt/keyrings/mongodb-server-9.asc") {
			t.Errorf("%s %s sources: %s", tc.id, tc.codename, sources)
		}
		if !strings.Contains(p.Changes[0].Content, "BEGIN PGP PUBLIC KEY BLOCK") {
			t.Error("the key file isn't MongoDB's key")
		}
		if !strings.Contains(p.Changes[4].Content, "--auth --bind_ip 127.0.0.1") {
			t.Errorf("drop-in: %s", p.Changes[4].Content)
		}
		other, _ := plan(t, "mongodb", map[string]any{"admin_user": "admin", "admin_password": "another password!"}, m)
		if other.Hash() != p.Hash() {
			t.Error("the admin password changes the plan's hash")
		}
	}
}

func TestMongoDBIsDoneOnceInstalledAndLeavesAnotherInstallAlone(t *testing.T) {
	withArch(t, "amd64")
	m := newEngineMachine("ubuntu", "noble")
	first, err := plan(t, "mongodb", map[string]any{"admin_user": "admin", "admin_password": mongoPassword}, m)
	if err != nil {
		t.Fatal(err)
	}
	m.packages["mongodb-org"], m.packages["mongodb-org-server"] = true, true
	var blocked *BlockedError
	if _, err := plan(t, "mongodb", map[string]any{"admin_user": "admin", "admin_password": mongoPassword}, m); !errors.As(err, &blocked) {
		t.Fatalf("MongoDB installed without the panel must be left alone: %v", err)
	}
	for _, c := range first.Changes {
		if c.Kind == StepFileWrite {
			m.files[c.Path] = c.Content
		}
	}
	m.enabled[mongodUnit] = true
	again, err := plan(t, "mongodb", map[string]any{"admin_user": "admin", "admin_password": mongoPassword}, m)
	if err != nil || len(again.Changes) != 0 {
		t.Fatalf("after applying: %v %+v", err, again)
	}
}

func TestMongoDBAdminPasswordNeverReachesACommandLineOrTheLog(t *testing.T) {
	ex := &echoExec{replies: map[string]string{"stdin": "MongoServerError: bad pwd " + mongoPassword + `"; quit()`}}
	a := &Applier{Exec: ex, Probe: emptyMachine()}
	var log strings.Builder
	undo, err := a.Apply(context.Background(), Change{Kind: StepMongoAdmin, User: "admin", Secret: mongoPassword + `"; quit()`}, &log)
	if err != nil || undo.Kind != undoNone {
		t.Fatalf("%v %+v", err, undo)
	}
	if ex.argv[0][1] != "start" || ex.argv[1][0] != mongoshBin || !slices.Contains(ex.argv[1], "--eval") {
		t.Fatalf("start, then wait: %v", ex.argv)
	}
	for _, argv := range ex.argv {
		if strings.Contains(strings.Join(argv, " "), "horse") {
			t.Fatalf("password on a command line: %v", argv)
		}
	}
	// The values travel as base64 JSON: a quote in the password can't end
	// a string or add code.
	if p := mongoParams(t, ex.stdin[0]); p["pwd"] != mongoPassword+`"; quit()` || p["user"] != "admin" {
		t.Fatalf("params: %v", p)
	}
	script := ex.argv[len(ex.argv)-1]
	if strings.Contains(strings.Join(script, " "), "quit()") {
		t.Fatalf("the password is in the script's source: %v", script)
	}
	if strings.Contains(log.String(), "horse") {
		t.Fatalf("password in the job log: %s", log.String())
	}
}

func TestMongoDBDatabaseLogsInAsTheAdmin(t *testing.T) {
	m := newEngineMachine("ubuntu", "noble")
	in := map[string]any{"database": "shop", "user": "shop", "password": mongoPassword, "admin_password": "admin horse battery"}
	var blocked *BlockedError
	if _, err := plan(t, "mongodb-database", in, m); !errors.As(err, &blocked) {
		t.Fatalf("no MongoDB must block: %v", err)
	}
	m.packages["mongodb-org-server"] = true
	p, err := plan(t, "mongodb-database", in, m)
	if err != nil {
		t.Fatal(err)
	}
	c := p.Changes[0]
	if c.Secret != mongoPassword || c.AdminSecret != "admin horse battery" || c.Settings["admin_user"] != "admin" {
		t.Fatalf("%+v", c)
	}
	ex := &echoExec{}
	var log strings.Builder
	if _, err := (&Applier{Exec: ex, Probe: m}).Apply(context.Background(), c, &log); err != nil {
		t.Fatal(err)
	}
	if p := mongoParams(t, ex.stdin[0]); p["admin"] != "admin" || p["adminPwd"] != "admin horse battery" || p["db"] != "shop" || p["pwd"] != mongoPassword {
		t.Fatalf("params: %v", p)
	}
	// --eval, not a script on stdin: piped scripts run line by line and
	// exit 0 when a line fails, so a failed login looked like success.
	script := ex.argv[len(ex.argv)-1]
	if !slices.Contains(script, "--eval") || !strings.Contains(strings.Join(script, " "), `role: "readWrite", db: p.db`) {
		t.Fatalf("script: %v", script)
	}
	for _, argv := range ex.argv {
		if strings.Contains(log.String(), "horse") || strings.Contains(strings.Join(argv, " "), "horse") {
			t.Fatal("a password reached the log or a command line")
		}
	}
	ex = &echoExec{fail: map[string]error{"stdin": errors.New("exit status 1")}}
	if _, err := (&Applier{Exec: ex, Probe: m}).Apply(context.Background(), c, &log); err == nil {
		t.Fatal("a failed mongosh script must fail the step")
	}
}

func TestRedisUser(t *testing.T) {
	m := newEngineMachine("debian", "bookworm")
	in := map[string]any{"user": "shop", "password": mongoPassword}
	var blocked *BlockedError
	if _, err := plan(t, "redis-user", in, m); !errors.As(err, &blocked) {
		t.Fatalf("no Redis must block: %v", err)
	}
	m.packages["redis-server"] = true
	p, err := plan(t, "redis-user", in, m)
	if err != nil {
		t.Fatal(err)
	}
	c := p.Changes[0]
	if c.Target != "redis" || c.Settings["keys"] != "~shop:*" {
		t.Fatalf("%+v", c)
	}
	all, _ := plan(t, "redis-user", map[string]any{"user": "shop", "password": mongoPassword, "own_keys": false}, m)
	if all.Changes[0].Settings["keys"] != "~*" {
		t.Fatalf("all keys: %+v", all.Changes[0])
	}
	if _, err := plan(t, "redis-user", map[string]any{"user": "default", "password": mongoPassword}, m); err == nil {
		t.Fatal("the default account must be refused")
	}

	ex := &echoExec{replies: map[string]string{"INFO server": "# Server\r\nredis_version:7.0.15\r\n", "CONFIG GET aclfile": "aclfile\n\n", "stdin": "OK\n"}}
	a := &Applier{Exec: ex, Probe: m}
	var log strings.Builder
	undo, err := a.Apply(context.Background(), c, &log)
	if err != nil || undo.Kind != undoRedisUserDelete {
		t.Fatalf("%v %+v", err, undo)
	}
	sum := sha256.Sum256([]byte(mongoPassword))
	want := "ACL SETUSER shop reset on #" + hex.EncodeToString(sum[:]) + " ~shop:* &* +@all -@admin -@dangerous +info\n"
	if ex.stdin[0] != want || ex.stdin[1] != "CONFIG REWRITE\n" {
		t.Fatalf("commands: %q", ex.stdin)
	}
	if strings.Contains(log.String(), "horse") || strings.Contains(strings.Join(ex.stdin, ""), "horse") {
		t.Fatal("the password left the helper")
	}
	if err := a.Revert(context.Background(), undo, io.Discard); err != nil || ex.stdin[len(ex.stdin)-2] != "ACL DELUSER shop\n" {
		t.Fatalf("undo: %v %q", err, ex.stdin)
	}

	// An aclfile means ACL SAVE; an error reply fails the step.
	ex = &echoExec{replies: map[string]string{"CONFIG GET aclfile": "aclfile\n/etc/redis/users.acl\n", "stdin": "OK\n"}}
	if _, err := (&Applier{Exec: ex, Probe: m}).Apply(context.Background(), c, io.Discard); err != nil || ex.stdin[1] != "ACL SAVE\n" {
		t.Fatalf("aclfile: %v %q", err, ex.stdin)
	}
	ex = &echoExec{replies: map[string]string{"stdin": "ERR Error in ACL SETUSER modifier\n"}}
	if _, err := (&Applier{Exec: ex, Probe: m}).Apply(context.Background(), c, io.Discard); err == nil {
		t.Fatal("an error reply must fail the step")
	}

	m.dbs["redis/user/shop"] = true
	if p, err := plan(t, "redis-user", in, m); err != nil || len(p.Changes) != 0 {
		t.Fatalf("an existing account is left alone: %v %+v", err, p)
	}
	m.packages["valkey-server"] = true
	m.dbs = map[string]bool{}
	if p, _ := plan(t, "redis-user", in, m); p.Changes[0].Target != "valkey" {
		t.Fatalf("valkey: %+v", p.Changes[0])
	}
}

func TestRedisACLRuleGivesChannelsWhereTheServerKnowsThem(t *testing.T) {
	for info, want := range map[string]bool{
		"redis_version:6.0.16\n": false, "redis_version:6.2.7\n": true, "redis_version:7.0.15\n": true,
		"valkey_version:8.1.1\nredis_version:7.2.4\n": true, "": false,
	} {
		major, minor := redisVersion(info)
		if got := strings.Contains(redisACLRule("a", "h", "~*", major, minor), " &*"); got != want {
			t.Errorf("%q: channels %v, want %v", info, got, want)
		}
	}
}

func TestValkeyAndMySQLOnlyWhereTheDistributionPackagesThem(t *testing.T) {
	for _, tc := range []struct {
		recipe, id, codename string
		ok                   bool
	}{
		{"valkey", "debian", "bookworm", false},
		{"valkey", "debian", "trixie", true},
		{"valkey", "ubuntu", "jammy", false},
		{"valkey", "ubuntu", "noble", true},
		{"mysql", "debian", "trixie", false},
		{"mysql", "ubuntu", "jammy", true},
	} {
		m := newEngineMachine(tc.id, tc.codename)
		_, err := plan(t, tc.recipe, nil, m)
		var blocked *BlockedError
		if tc.ok != (err == nil) || (!tc.ok && !errors.As(err, &blocked)) {
			t.Errorf("%s on %s %s: %v", tc.recipe, tc.id, tc.codename, err)
		}
	}
	m := newEngineMachine("ubuntu", "noble")
	m.packages["redis-server"] = true
	var blocked *BlockedError
	if _, err := plan(t, "valkey", nil, m); !errors.As(err, &blocked) {
		t.Fatalf("Valkey next to Redis: %v", err)
	}
	m = newEngineMachine("ubuntu", "noble")
	m.packages["mariadb-server"] = true
	if _, err := plan(t, "mysql", nil, m); !errors.As(err, &blocked) {
		t.Fatalf("MySQL next to MariaDB: %v", err)
	}
}

func TestMySQLDatabaseSendsThePasswordOnStdinOnly(t *testing.T) {
	m := newEngineMachine("ubuntu", "noble")
	m.packages["mysql-server"] = true
	in := map[string]any{"database": "shop", "user": "shop", "password": `it's a \ horse`}
	p, err := plan(t, "mysql-database", in, m)
	if err != nil {
		t.Fatal(err)
	}
	ex := &echoExec{}
	var log strings.Builder
	if _, err := (&Applier{Exec: ex, Probe: m}).Apply(context.Background(), p.Changes[0], &log); err != nil {
		t.Fatal(err)
	}
	if ex.argv[0][0] != mysqlBin || !strings.Contains(ex.stdin[0], `IDENTIFIED WITH caching_sha2_password BY 'it\'s a \\ horse'`) {
		t.Fatalf("%v %s", ex.argv, ex.stdin)
	}
	if strings.Contains(log.String(), "horse") {
		t.Fatalf("password in the log: %s", log.String())
	}
}

func TestMemcachedSetsItsMemoryThroughADropIn(t *testing.T) {
	m := newEngineMachine("debian", "bookworm")
	p, err := plan(t, "memcached", map[string]any{"memory": float64(256)}, m)
	if err != nil {
		t.Fatal(err)
	}
	if got := kinds(p); !slices.Equal(got, []StepKind{StepAptInstall, StepFileWrite, StepServiceReconfigure, StepServiceEnable}) {
		t.Fatalf("%v", got)
	}
	if !strings.Contains(p.Changes[1].Content, "-l 127.0.0.1 -p 11211 -U 0 -m 256 ") {
		t.Fatalf("%s", p.Changes[1].Content)
	}
	rec := &recorder{}
	undo, err := (&Applier{Exec: rec, Probe: m}).Apply(context.Background(), p.Changes[2], io.Discard)
	if err != nil || !undo.IsDeferred() {
		t.Fatalf("%v %+v", err, undo)
	}
	if !slices.Equal(rec.argv[0], []string{systemctl, "daemon-reload"}) || !slices.Equal(rec.argv[1], []string{systemctl, "try-restart", "memcached.service"}) {
		t.Fatalf("%v", rec.argv)
	}
	m.packages["memcached"] = true
	m.files[p.Changes[1].Path] = p.Changes[1].Content
	m.enabled["memcached.service"] = true
	if again, err := plan(t, "memcached", map[string]any{"memory": float64(256)}, m); err != nil || len(again.Changes) != 0 {
		t.Fatalf("after applying: %v %+v", err, again)
	}
}
