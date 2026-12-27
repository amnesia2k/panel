package databases

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"runtime"
	"strings"
	"testing"

	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

func sqliteService(t *testing.T, worker func(context.Context, WorkerSpec, []byte) ([]byte, error)) (*Service, string) {
	t.Helper()
	if runtime.GOOS == "linux" && os.Geteuid() == 0 {
		t.Skip("files made by root are refused by design")
	}
	root := t.TempDir()
	writeFile(t, root+"/var/www/shop/db.sqlite3", sqliteBytes())
	return &Service{
		Root: root, ScanRoots: []string{"/var/www"}, InstallDir: "/opt/panel/current", RunWorker: worker,
		LookupUser: func(uint32) (string, string, error) { return "alice", "/home/alice", nil },
	}, root
}

func TestSqliteQueryRunsTheWorkerAsTheOwner(t *testing.T) {
	var got WorkerSpec
	var req workerRequest
	s, _ := sqliteService(t, func(_ context.Context, spec WorkerSpec, stdin []byte) ([]byte, error) {
		got = spec
		_ = json.Unmarshal(stdin, &req)
		return []byte(`{"ok":true,"columns":["id","name"],"rows":[[1,"a"],[2,null]],"rowsChanged":0,"truncated":true}`), nil
	})
	res, err := s.SqliteQuery(context.Background(), rpc.Caller{Role: protocol.RoleViewer}, protocol.DatabasesSqliteQueryParams{
		Path: "/var/www/shop/db.sqlite3", Sql: "SELECT * FROM users", MaxRows: 2, TimeoutMs: 120000,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Rows) != 2 || !res.Truncated || res.Columns[1] != "name" {
		t.Errorf("res = %+v", res)
	}
	if got.User != "alice" || got.Dir != "/var/www/shop" || got.Timeout != maxQueryTime ||
		got.Argv[0] != "/opt/panel/current/runtime/node/bin/node" || !strings.HasSuffix(got.Argv[2], "/api/apps/api/dist/workers/sqlite-worker.js") {
		t.Errorf("spec = %+v", got)
	}
	if !req.ReadOnly || req.BusyTimeoutMs != maxBusyWait.Milliseconds() || req.Params == nil {
		t.Errorf("a viewer's request must be read-only: %+v", req)
	}
}

func TestSqliteQueryAdminMayWrite(t *testing.T) {
	var req workerRequest
	s, _ := sqliteService(t, func(_ context.Context, _ WorkerSpec, stdin []byte) ([]byte, error) {
		_ = json.Unmarshal(stdin, &req)
		return []byte(`{"ok":true,"columns":[],"rows":[],"rowsChanged":3,"truncated":false}`), nil
	})
	res, err := s.SqliteQuery(context.Background(), rpc.Caller{Role: protocol.RoleAdmin}, protocol.DatabasesSqliteQueryParams{
		Path: "/var/www/shop/db.sqlite3", Sql: "UPDATE t SET a = 1", MaxRows: 10, TimeoutMs: 1000,
	})
	if err != nil || res.RowsChanged != 3 || req.ReadOnly || req.BusyTimeoutMs != 1000 {
		t.Fatalf("res = %+v, req = %+v, err = %v", res, req, err)
	}
}

func TestSqliteQueryErrors(t *testing.T) {
	answer, runErr := []byte(`{"ok":false,"error":"no such table: x"}`), error(nil)
	s, root := sqliteService(t, func(context.Context, WorkerSpec, []byte) ([]byte, error) { return answer, runErr })
	writeFile(t, root+"/var/www/shop/plain.db", []byte("hello"))
	writeFile(t, root+"/etc/secret.db", sqliteBytes())
	call := func(path string) error {
		_, err := s.SqliteQuery(context.Background(), rpc.Caller{Role: protocol.RoleAdmin}, protocol.DatabasesSqliteQueryParams{Path: path, Sql: "SELECT 1", MaxRows: 1, TimeoutMs: 1000})
		return err
	}
	code := func(err error) protocol.RpcErrorCode {
		var r *rpc.Error
		if errors.As(err, &r) {
			return r.Code
		}
		return ""
	}
	if err := call("/var/www/shop/db.sqlite3"); code(err) != protocol.RpcErrorCodeBadRequest || !strings.Contains(err.Error(), "no such table") {
		t.Errorf("SQL error: %v", err)
	}
	for path, want := range map[string]protocol.RpcErrorCode{
		"/var/www/shop/plain.db":          protocol.RpcErrorCodeBadRequest,
		"/etc/secret.db":                  protocol.RpcErrorCodeBadRequest,
		"/var/www/shop/../../../etc/x.db": protocol.RpcErrorCodeBadRequest,
		"/var/www/shop/missing.db":        protocol.RpcErrorCodeNotFound,
	} {
		if err := call(path); code(err) != want {
			t.Errorf("%s: err = %v, want %s", path, err, want)
		}
	}
	runErr = ErrWorkerTimeout
	if err := call("/var/www/shop/db.sqlite3"); code(err) != protocol.RpcErrorCodeTimeout {
		t.Errorf("timeout: %v", err)
	}
	runErr, answer = nil, []byte(`{"ok":tr`)
	if err := call("/var/www/shop/db.sqlite3"); code(err) != protocol.RpcErrorCodeInternal {
		t.Errorf("cut-off answer: %v", err)
	}
}

func TestSqliteQueryRefusesSymlinks(t *testing.T) {
	s, root := sqliteService(t, func(context.Context, WorkerSpec, []byte) ([]byte, error) { return nil, nil })
	if err := os.Symlink(root+"/var/www/shop", root+"/var/www/link"); err != nil {
		t.Skip("symbolic links unavailable here:", err)
	}
	_, err := s.SqliteQuery(context.Background(), rpc.Caller{Role: protocol.RoleAdmin}, protocol.DatabasesSqliteQueryParams{Path: "/var/www/link/db.sqlite3", Sql: "SELECT 1", MaxRows: 1, TimeoutMs: 1000})
	if err == nil || !strings.Contains(err.Error(), "symbolic link") {
		t.Fatalf("err = %v", err)
	}
}

func TestWorkerArgsSandbox(t *testing.T) {
	args := strings.Join(workerArgs(WorkerSpec{UID: 1000, GID: 1000, User: "alice", Home: "/home/alice", Dir: "/var/www/shop", Timeout: maxQueryTime, Argv: []string{"/node", "w.js"}}), " ")
	for _, want := range []string{"--uid=1000", "--pipe", "PrivateNetwork=yes", "NoNewPrivileges=yes", "RuntimeMaxSec=26", "MemoryMax=512M", "-- /node w.js"} {
		if !strings.Contains(args, want) {
			t.Errorf("args lack %q: %s", want, args)
		}
	}
}
