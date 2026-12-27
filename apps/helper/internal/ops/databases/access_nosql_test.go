package databases

import (
	"context"
	"errors"
	"strings"
	"testing"

	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

const testPassword = "Secret0123456789Secret0123456789"

// fakeCLI answers like redis-cli or mongosh would, and records the scripts.
type fakeCLI struct {
	scripts []string
	aclfile string
	locked  bool // the server asks for a password
	refuse  string
}

func (f *fakeCLI) run(_ context.Context, engine protocol.DatabaseAccessEngine, port int, script string) (string, error) {
	f.scripts = append(f.scripts, script)
	if f.locked {
		if engine == protocol.DatabaseAccessEngineMongodb {
			return "PANEL_ERR command createUser requires authentication\n", nil
		}
		return "NOAUTH Authentication required.\n", nil
	}
	if strings.HasPrefix(script, "CONFIG GET aclfile") {
		return "aclfile\n" + f.aclfile + "\n", nil
	}
	if f.refuse != "" {
		return "ERR " + f.refuse + "\n", nil
	}
	if engine == protocol.DatabaseAccessEngineMongodb {
		if strings.Contains(script, "dropUser") {
			return "PANEL_OK dropped\n", nil
		}
		return "PANEL_OK\n", nil
	}
	if strings.HasPrefix(script, "ACL DELUSER") {
		return "1\nOK\n", nil
	}
	return "OK\nOK\n", nil
}

func newNoSQL(f *fakeCLI) *Service {
	return &Service{
		AdminCLI:    f.run,
		NewPassword: func() (string, error) { return testPassword, nil },
	}
}

func TestRedisRulesNeverAllowDangerousCommands(t *testing.T) {
	ro := redisRules(protocol.DatabaseAccessModeRead)
	rw := redisRules(protocol.DatabaseAccessModeWrite)
	if !strings.HasSuffix(ro, "-@dangerous") || strings.Contains(ro, "@write") {
		t.Fatalf("read rules: %q", ro)
	}
	if !strings.Contains(rw, "+@write") || !strings.Contains(rw, "-@dangerous") || !strings.HasSuffix(rw, "-@admin") {
		t.Fatalf("write rules: %q", rw)
	}
}

func TestRedisAccessCreateResetsTheAccountAndPersistsIt(t *testing.T) {
	for _, tc := range []struct{ aclfile, persist string }{{"", "CONFIG REWRITE"}, {"/etc/redis/users.acl", "ACL SAVE"}} {
		f := &fakeCLI{aclfile: tc.aclfile}
		s := newNoSQL(f)
		out, err := s.AccessCreate(context.Background(), rpc.Caller{User: "ada"}, protocol.DatabasesAccessCreateParams{Engine: protocol.DatabaseAccessEngineRedis, Mode: protocol.DatabaseAccessModeRead})
		if err != nil {
			t.Fatal(err)
		}
		if out.User != "panel_ro" || out.Password != testPassword || out.Host != "127.0.0.1" || out.Port != 6379 || out.Socket != "" {
			t.Fatalf("result: %+v", out)
		}
		script := f.scripts[len(f.scripts)-1]
		want := "ACL SETUSER panel_ro reset on >" + testPassword + " ~* +@read +@connection -@dangerous\n" + tc.persist + "\n"
		if script != want {
			t.Fatalf("script:\n%s\nwant:\n%s", script, want)
		}
	}
}

func TestPreviewMasksThePassword(t *testing.T) {
	for _, engine := range []protocol.DatabaseAccessEngine{protocol.DatabaseAccessEngineValkey, protocol.DatabaseAccessEngineMongodb} {
		s := newNoSQL(&fakeCLI{})
		p, err := s.AccessPreview(context.Background(), rpc.Caller{}, protocol.DatabasesAccessPreviewParams{Engine: engine, Mode: protocol.DatabaseAccessModeWrite})
		if err != nil {
			t.Fatal(err)
		}
		joined := strings.Join(p.Statements, "\n")
		if p.User != "panel_rw" || !strings.Contains(joined, maskedPassword) || strings.Contains(joined, testPassword) {
			t.Fatalf("%s preview: %+v", engine, p)
		}
	}
}

func TestMongoAccessUsesAnyDatabaseRolesOnly(t *testing.T) {
	f := &fakeCLI{}
	s := newNoSQL(f)
	out, err := s.AccessCreate(context.Background(), rpc.Caller{}, protocol.DatabasesAccessCreateParams{Engine: protocol.DatabaseAccessEngineMongodb, Mode: protocol.DatabaseAccessModeRead})
	if err != nil {
		t.Fatal(err)
	}
	if out.Port != 27017 {
		t.Fatalf("port %d", out.Port)
	}
	script := f.scripts[0]
	if !strings.Contains(script, `role: "readAnyDatabase", db: "admin"`) || strings.Contains(script, "root") || strings.Count(strings.TrimSuffix(script, "\n"), "\n") != 0 {
		t.Fatalf("script: %s", script)
	}
}

func TestAServerThatAsksForAPasswordIsRefusedPlainly(t *testing.T) {
	for _, engine := range []protocol.DatabaseAccessEngine{protocol.DatabaseAccessEngineRedis, protocol.DatabaseAccessEngineMongodb} {
		s := newNoSQL(&fakeCLI{locked: true})
		_, err := s.AccessCreate(context.Background(), rpc.Caller{}, protocol.DatabasesAccessCreateParams{Engine: engine, Mode: protocol.DatabaseAccessModeRead})
		if err == nil || !strings.Contains(err.Error(), "never reads a database's own password files") {
			t.Fatalf("%s: %v", engine, err)
		}
	}
}

func TestRedisRefusalKeepsThePasswordOut(t *testing.T) {
	s := newNoSQL(&fakeCLI{refuse: "bad rule >" + testPassword})
	_, err := s.AccessCreate(context.Background(), rpc.Caller{}, protocol.DatabasesAccessCreateParams{Engine: protocol.DatabaseAccessEngineRedis, Mode: protocol.DatabaseAccessModeRead})
	if err == nil || strings.Contains(err.Error(), testPassword) {
		t.Fatalf("err: %v", err)
	}
}

func TestNoSQLAccessDrop(t *testing.T) {
	f := &fakeCLI{}
	s := newNoSQL(f)
	out, err := s.AccessDrop(context.Background(), rpc.Caller{}, protocol.DatabasesAccessDropParams{Engine: protocol.DatabaseAccessEngineRedis, Mode: protocol.DatabaseAccessModeWrite})
	if err != nil || !out.Dropped || f.scripts[len(f.scripts)-1] != "ACL DELUSER panel_rw\nCONFIG REWRITE\n" {
		t.Fatalf("redis drop: %+v %v %q", out, err, f.scripts)
	}
	out, err = s.AccessDrop(context.Background(), rpc.Caller{}, protocol.DatabasesAccessDropParams{Engine: protocol.DatabaseAccessEngineMongodb, Mode: protocol.DatabaseAccessModeRead})
	if err != nil || !out.Dropped {
		t.Fatalf("mongo drop: %+v %v", out, err)
	}
}

func TestRedisErrorFindsRefusals(t *testing.T) {
	if redisError("OK\n(error) ERR unknown command\n") == "" || redisError("NOPERM no\n") == "" || redisError("OK\n1\n") != "" {
		t.Fatal("redisError")
	}
}

// lockedCLI asks for a login unless the script starts with the right one.
type lockedCLI struct {
	fakeCLI
	login string
}

func (f *lockedCLI) run(ctx context.Context, engine protocol.DatabaseAccessEngine, port int, script string) (string, error) {
	first, rest, _ := strings.Cut(script, "\n")
	switch {
	case engine == protocol.DatabaseAccessEngineMongodb && strings.Contains(first, ".auth("):
		if !strings.Contains(first, f.login) {
			f.scripts = append(f.scripts, script)
			return "", errors.New("exit 1: PANEL_AUTHFAIL Authentication failed.")
		}
		f.locked = false
		out, err := f.fakeCLI.run(ctx, engine, port, rest)
		f.locked = true
		return out, err
	case strings.HasPrefix(first, "AUTH "):
		if first != "AUTH "+f.login {
			f.scripts = append(f.scripts, script)
			return "WRONGPASS invalid username-password pair\nNOAUTH Authentication required.\n", nil
		}
		f.locked = false
		out, err := f.fakeCLI.run(ctx, engine, port, rest)
		f.locked = true
		return "OK\n" + out, err
	}
	return f.fakeCLI.run(ctx, engine, port, script)
}

func TestPreviewSaysWhenALoginIsNeeded(t *testing.T) {
	for _, engine := range []protocol.DatabaseAccessEngine{protocol.DatabaseAccessEngineRedis, protocol.DatabaseAccessEngineMongodb} {
		for _, locked := range []bool{false, true} {
			s := newNoSQL(&fakeCLI{locked: locked})
			p, err := s.AccessPreview(context.Background(), rpc.Caller{}, protocol.DatabasesAccessPreviewParams{Engine: engine, Mode: protocol.DatabaseAccessModeRead})
			if err != nil {
				t.Fatal(err)
			}
			if p.AdminLogin != locked || len(p.Statements) == 0 {
				t.Fatalf("%s locked=%v: %+v", engine, locked, p)
			}
		}
	}
}

func TestATypedAdminLoginCreatesTheAccountAndIsKeptOut(t *testing.T) {
	const adminPassword = `pa ss"\word`
	for _, tc := range []struct {
		engine protocol.DatabaseAccessEngine
		login  string
	}{
		{protocol.DatabaseAccessEngineMongodb, `.auth("root", "pa ss\"\\word")`},
		{protocol.DatabaseAccessEngineRedis, `"root" "pa ss\"\\word"`},
	} {
		f := &lockedCLI{fakeCLI: fakeCLI{locked: true}, login: tc.login}
		s := &Service{AdminCLI: f.run, NewPassword: func() (string, error) { return testPassword, nil }}
		create := func(password string) error {
			_, err := s.AccessCreate(context.Background(), rpc.Caller{}, protocol.DatabasesAccessCreateParams{
				Engine: tc.engine, Mode: protocol.DatabaseAccessModeRead, AdminUser: str("root"), AdminPassword: str(password)})
			return err
		}
		if err := create(adminPassword); err != nil {
			t.Fatalf("%s: %v", tc.engine, err)
		}
		err := create("wrong")
		if err == nil || !strings.Contains(err.Error(), "refused that administrator login") {
			t.Fatalf("%s wrong login: %v", tc.engine, err)
		}
	}
}

func TestAnAdminLoginWithALineBreakIsRefused(t *testing.T) {
	s := newNoSQL(&fakeCLI{})
	_, err := s.AccessCreate(context.Background(), rpc.Caller{}, protocol.DatabasesAccessCreateParams{
		Engine: protocol.DatabaseAccessEngineRedis, Mode: protocol.DatabaseAccessModeRead, AdminPassword: str("a\nFLUSHALL")})
	if err == nil || !strings.Contains(err.Error(), "control characters") {
		t.Fatalf("err: %v", err)
	}
}
