package databases

import (
	"context"
	"errors"
	"strings"
	"testing"

	"panel/helper/internal/audit"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// fakeServer answers the catalog queries like a small server would, and
// records the scripts Apply ran.
type fakeServer struct {
	applied  []string
	applyErr error
	exists   bool
}

func (f *fakeServer) query(_ context.Context, engine protocol.DatabaseAccessEngine, db, sql string) (string, error) {
	switch {
	case strings.Contains(sql, "FROM pg_database WHERE datallowconn"):
		return "postgres\nshop\n", nil
	case strings.Contains(sql, "FROM pg_namespace"):
		if db == "shop" {
			return "public" + fieldSep + "shop\n" + "public" + fieldSep + "postgres\n" + "billing" + fieldSep + "shop\n", nil
		}
		return "public" + fieldSep + "postgres\n", nil
	case strings.Contains(sql, "information_schema.schemata"):
		return "information_schema\nmy_app\nmysql\nperformance_schema\nsys\n", nil
	case sql == "SHOW port":
		return "5432\n", nil
	case strings.Contains(sql, "@@port"):
		return "3306\t/run/mysqld/mysqld.sock\n", nil
	case strings.Contains(sql, "pg_roles WHERE rolname"):
		if f.exists {
			return "1\n", nil
		}
		return "", nil
	case strings.Contains(sql, "mysql.user"):
		if f.exists {
			return "2\n", nil
		}
		return "0\n", nil
	}
	return "", errors.New("unexpected query: " + sql)
}

func (f *fakeServer) apply(_ context.Context, _ protocol.DatabaseAccessEngine, script string) error {
	f.applied = append(f.applied, script)
	return f.applyErr
}

func newAccess(f *fakeServer, events *[]audit.Event) *Service {
	return &Service{
		Query: f.query, Apply: f.apply,
		NewPassword: func() (string, error) { return "Secret0123456789Secret0123456789", nil },
		Audit:       func(e audit.Event) { *events = append(*events, e) },
	}
}

func TestPostgresPreviewGrantsPerSchemaAndMasksThePassword(t *testing.T) {
	var events []audit.Event
	s := newAccess(&fakeServer{}, &events)
	res, err := s.AccessPreview(context.Background(), rpc.Caller{}, protocol.DatabasesAccessPreviewParams{Engine: protocol.DatabaseAccessEnginePostgresql, Mode: protocol.DatabaseAccessModeRead})
	if err != nil {
		t.Fatal(err)
	}
	all := strings.Join(res.Statements, "\n")
	if res.User != "panel_ro" || !strings.Contains(all, "PASSWORD '********'") {
		t.Fatalf("preview = %s", all)
	}
	for _, want := range []string{
		`\connect "shop"`,
		`GRANT SELECT ON ALL TABLES IN SCHEMA "billing" TO "panel_ro";`,
		`ALTER DEFAULT PRIVILEGES FOR ROLE "shop" IN SCHEMA "public" GRANT SELECT ON TABLES TO "panel_ro";`,
		"NOSUPERUSER",
	} {
		if !strings.Contains(all, want) {
			t.Errorf("preview lacks %q:\n%s", want, all)
		}
	}
	if strings.Contains(all, "pg_read_all_data") || strings.Contains(all, "INSERT") {
		t.Errorf("read-only preview grants too much:\n%s", all)
	}
}

func TestPostgresCreateUsesTheVerifierAndReturnsTCP(t *testing.T) {
	f := &fakeServer{}
	var events []audit.Event
	s := newAccess(f, &events)
	res, err := s.AccessCreate(context.Background(), rpc.Caller{User: "alice"}, protocol.DatabasesAccessCreateParams{Engine: protocol.DatabaseAccessEnginePostgresql, Mode: protocol.DatabaseAccessModeWrite})
	if err != nil {
		t.Fatal(err)
	}
	if res.User != "panel_rw" || res.Password != "Secret0123456789Secret0123456789" || res.Host != "127.0.0.1" || res.Port != 5432 || res.Socket != "" {
		t.Fatalf("res = %+v", res)
	}
	script := f.applied[0]
	if strings.Contains(script, res.Password) || !strings.Contains(script, "PASSWORD 'SCRAM-SHA-256$") {
		t.Fatalf("script holds the password or no verifier:\n%s", script)
	}
	if !strings.Contains(script, "GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES") {
		t.Errorf("write account lacks write grants:\n%s", script)
	}
	if len(events) != 1 || !events[0].OK || strings.Contains(events[0].Detail, res.Password) {
		t.Errorf("audit = %+v", events)
	}
}

func TestMariaDBGrantsPerDatabaseNeverOnSystemSchemas(t *testing.T) {
	f := &fakeServer{}
	var events []audit.Event
	s := newAccess(f, &events)
	res, err := s.AccessCreate(context.Background(), rpc.Caller{}, protocol.DatabasesAccessCreateParams{Engine: protocol.DatabaseAccessEngineMariadb, Mode: protocol.DatabaseAccessModeRead})
	if err != nil {
		t.Fatal(err)
	}
	script := f.applied[0]
	if strings.Contains(script, res.Password) || !strings.Contains(script, "IDENTIFIED BY PASSWORD '*") {
		t.Fatalf("MariaDB script should hold the hash only:\n%s", script)
	}
	if !strings.Contains(script, "GRANT SELECT, SHOW VIEW ON `my\\_app`.* TO 'panel_ro'@'localhost';") {
		t.Errorf("no escaped per-database grant:\n%s", script)
	}
	for _, bad := range []string{"*.*", "`mysql`", "`sys`", "GRANT OPTION ON", "INSERT"} {
		if strings.Contains(script, bad) {
			t.Errorf("script contains %q:\n%s", bad, script)
		}
	}
	if res.Socket != "/run/mysqld/mysqld.sock" || res.Port != 3306 {
		t.Errorf("res = %+v", res)
	}
}

func TestMySQLUsesAPlainIdentifiedClause(t *testing.T) {
	got := mysqlScript("panel_rw", mysqlIdentified(protocol.DatabaseAccessEngineMysql, "pw"), protocol.DatabaseAccessModeWrite, []string{"shop"})
	all := strings.Join(got, "\n")
	if !strings.Contains(all, "IDENTIFIED BY 'pw'") || !strings.Contains(all, "INSERT, UPDATE, DELETE ON `shop`.*") || !strings.Contains(all, "'panel_rw'@'127.0.0.1'") {
		t.Fatalf("script = %s", all)
	}
}

func TestCreateErrorNeverCarriesThePassword(t *testing.T) {
	f := &fakeServer{applyErr: errors.New("ERROR 1064: near 'Secret0123456789Secret0123456789'")}
	var events []audit.Event
	s := newAccess(f, &events)
	_, err := s.AccessCreate(context.Background(), rpc.Caller{}, protocol.DatabasesAccessCreateParams{Engine: protocol.DatabaseAccessEngineMysql, Mode: protocol.DatabaseAccessModeRead})
	if err == nil || strings.Contains(err.Error(), "Secret0123") {
		t.Fatalf("err = %v", err)
	}
	if len(events) != 1 || events[0].OK {
		t.Errorf("failed create not audited as failed: %+v", events)
	}
}

func TestDropKeepsObjectsAndReportsMissingAccounts(t *testing.T) {
	f := &fakeServer{}
	var events []audit.Event
	s := newAccess(f, &events)
	res, err := s.AccessDrop(context.Background(), rpc.Caller{}, protocol.DatabasesAccessDropParams{Engine: protocol.DatabaseAccessEnginePostgresql, Mode: protocol.DatabaseAccessModeWrite})
	if err != nil || res.Dropped || len(f.applied) != 0 {
		t.Fatalf("missing role: res = %+v, err = %v, applied = %v", res, err, f.applied)
	}
	f.exists = true
	res, err = s.AccessDrop(context.Background(), rpc.Caller{}, protocol.DatabasesAccessDropParams{Engine: protocol.DatabaseAccessEnginePostgresql, Mode: protocol.DatabaseAccessModeWrite})
	if err != nil || !res.Dropped {
		t.Fatalf("res = %+v, err = %v", res, err)
	}
	script := f.applied[0]
	if strings.Index(script, "REASSIGN OWNED") > strings.Index(script, "DROP OWNED") || !strings.HasSuffix(strings.TrimSpace(script), `DROP ROLE IF EXISTS "panel_rw";`) {
		t.Errorf("drop script order:\n%s", script)
	}
	res, err = s.AccessDrop(context.Background(), rpc.Caller{}, protocol.DatabasesAccessDropParams{Engine: protocol.DatabaseAccessEngineMariadb, Mode: protocol.DatabaseAccessModeRead})
	if err != nil || !res.Dropped || !strings.Contains(f.applied[1], "DROP USER IF EXISTS 'panel_ro'@'localhost', 'panel_ro'@'127.0.0.1';") {
		t.Fatalf("mariadb drop: %+v %v %v", res, err, f.applied)
	}
}

func TestAccessRefusesOtherEngines(t *testing.T) {
	var events []audit.Event
	s := newAccess(&fakeServer{}, &events)
	_, err := s.AccessPreview(context.Background(), rpc.Caller{}, protocol.DatabasesAccessPreviewParams{Engine: "sqlite", Mode: protocol.DatabaseAccessModeRead})
	var rerr *rpc.Error
	if !errors.As(err, &rerr) || rerr.Code != protocol.RpcErrorCodeBadRequest {
		t.Fatalf("err = %v", err)
	}
}

func TestQuotingAndNames(t *testing.T) {
	if pgIdent(`we"ird`) != `"we""ird"` || mysqlIdent("a`b") != "`a``b`" || mysqlGrantDB("my_app%") != "`my\\_app\\%`" {
		t.Fatal("quoting")
	}
	if safeName("bad\nname") || safeName("") || !safeName("ok name") {
		t.Fatal("safeName")
	}
}

func TestRandomPassword(t *testing.T) {
	a, err := randomPassword()
	b, _ := randomPassword()
	if err != nil || len(a) != passwordLength || a == b || strings.Trim(a, passwordChars) != "" {
		t.Fatalf("a = %q, b = %q, err = %v", a, b, err)
	}
}
