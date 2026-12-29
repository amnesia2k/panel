package databases

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/base64"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"panel/helper/internal/audit"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

func str(s string) *string { return &s }

func newDumper(t *testing.T, run func(ctx context.Context, spec DumpSpec, w io.Writer) error) (*Service, *[]audit.Event, *[]DumpSpec) {
	t.Helper()
	var events []audit.Event
	var specs []DumpSpec
	s := newAccess(&fakeServer{}, &events)
	s.DumpDir = t.TempDir()
	// Stop whatever still runs before the folder is removed (Windows
	// can't delete a file a goroutine still has open).
	t.Cleanup(func() {
		d := s.dumpTable()
		d.mu.Lock()
		jobs := make([]*dumpJob, 0, len(d.jobs))
		for _, j := range d.jobs {
			jobs = append(jobs, j)
		}
		d.mu.Unlock()
		for _, j := range jobs {
			j.cancel()
			for deadline := time.Now().Add(2 * time.Second); time.Now().Before(deadline); time.Sleep(5 * time.Millisecond) {
				if _, done, _ := j.state(); done {
					break
				}
			}
		}
	})
	// Each dump runs on its own goroutine, so two running at once would
	// append together; tests read specs only after a dump has finished.
	var specsMu sync.Mutex
	s.RunDump = func(ctx context.Context, spec DumpSpec, w io.Writer) error {
		specsMu.Lock()
		specs = append(specs, spec)
		specsMu.Unlock()
		return run(ctx, spec, w)
	}
	return s, &events, &specs
}

// readAll reads a dump to the end the way the API does.
func readAll(t *testing.T, s *Service, c rpc.Caller, id string) ([]byte, string) {
	t.Helper()
	var gz []byte
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		res, err := s.DumpRead(context.Background(), c, protocol.DatabasesDumpReadParams{DumpID: id, Offset: len(gz)})
		if err != nil {
			t.Fatal(err)
		}
		if res.Error != "" {
			return nil, res.Error
		}
		part, _ := base64.StdEncoding.DecodeString(res.Data)
		gz = append(gz, part...)
		if res.Done {
			zr, err := gzip.NewReader(bytes.NewReader(gz))
			if err != nil {
				t.Fatal(err)
			}
			plain, err := io.ReadAll(zr)
			if err != nil {
				t.Fatal(err)
			}
			return plain, ""
		}
		if res.Data == "" {
			time.Sleep(5 * time.Millisecond)
		}
	}
	t.Fatal("dump never finished")
	return nil, ""
}

func TestPostgresDumpStreamsAndCleansUp(t *testing.T) {
	big := strings.Repeat("INSERT INTO t VALUES (1);\n", 60_000) // > one chunk once compressed? at least several reads
	s, events, specs := newDumper(t, func(_ context.Context, _ DumpSpec, w io.Writer) error {
		_, err := io.WriteString(w, big)
		return err
	})
	alice := rpc.Caller{User: "alice", Role: protocol.RoleAdmin}
	res, err := s.DumpStart(context.Background(), alice, protocol.DatabasesDumpStartParams{Engine: protocol.DatabaseDumpEnginePostgresql, Database: str("shop")})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(res.Filename, "shop-") || !strings.HasSuffix(res.Filename, ".sql.gz") {
		t.Fatalf("filename %q", res.Filename)
	}
	plain, failed := readAll(t, s, alice, res.DumpID)
	if failed != "" || string(plain) != big {
		t.Fatalf("got %d bytes, error %q", len(plain), failed)
	}
	argv := strings.Join((*specs)[0].Argv, " ")
	if !strings.Contains(argv, "-u postgres") || !strings.Contains(argv, "--dbname=dbname='shop'") || (*specs)[0].As != nil {
		t.Fatalf("argv %s", argv)
	}
	if len(*events) != 1 || (*events)[0].Action != "databases.dump" || (*events)[0].User != "alice" {
		t.Fatalf("events %+v", *events)
	}
	entries, _ := os.ReadDir(s.DumpDir)
	if len(entries) != 0 {
		t.Fatalf("dump left behind: %v", entries)
	}
	if _, err := s.DumpRead(context.Background(), alice, protocol.DatabasesDumpReadParams{DumpID: res.DumpID}); err == nil {
		t.Fatal("a read dump can be read again")
	}
}

func TestDumpRefusesUnknownOrOptionLikeDatabases(t *testing.T) {
	s, _, _ := newDumper(t, func(context.Context, DumpSpec, io.Writer) error { return nil })
	for _, db := range []string{"", "nope", "-h", "evil\nname"} {
		_, err := s.DumpStart(context.Background(), rpc.Caller{User: "a"}, protocol.DatabasesDumpStartParams{Engine: protocol.DatabaseDumpEnginePostgresql, Database: str(db)})
		if err == nil {
			t.Fatalf("%q accepted", db)
		}
	}
	// MySQL: the system schemas are not offered.
	if _, err := s.DumpStart(context.Background(), rpc.Caller{User: "a"}, protocol.DatabasesDumpStartParams{Engine: protocol.DatabaseDumpEngineMysql, Database: str("mysql")}); err == nil {
		t.Fatal("mysql schema accepted")
	}
}

func TestMysqlDumpIsOneConsistentTransaction(t *testing.T) {
	s, _, specs := newDumper(t, func(context.Context, DumpSpec, io.Writer) error { return nil })
	c := rpc.Caller{User: "a"}
	res, err := s.DumpStart(context.Background(), c, protocol.DatabasesDumpStartParams{Engine: protocol.DatabaseDumpEngineMariadb, Database: str("my_app")})
	if err != nil {
		t.Fatal(err)
	}
	readAll(t, s, c, res.DumpID)
	argv := (*specs)[0].Argv
	if !slices.Contains(argv, "--single-transaction") || argv[len(argv)-1] != "my_app" || argv[len(argv)-2] != "--databases" {
		t.Fatalf("argv %v", argv)
	}
}

func TestDumpFailureIsReportedOnceAndOnlyToItsOwner(t *testing.T) {
	release := make(chan struct{})
	s, _, _ := newDumper(t, func(context.Context, DumpSpec, io.Writer) error {
		<-release
		return errors.New("pg_dump: error: permission denied for table secrets")
	})
	alice := rpc.Caller{User: "alice"}
	res, err := s.DumpStart(context.Background(), alice, protocol.DatabasesDumpStartParams{Engine: protocol.DatabaseDumpEnginePostgresql, Database: str("shop")})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.DumpRead(context.Background(), rpc.Caller{User: "bob"}, protocol.DatabasesDumpReadParams{DumpID: res.DumpID}); err == nil {
		t.Fatal("bob read alice's dump")
	}
	close(release)
	_, failed := readAll(t, s, alice, res.DumpID)
	if !strings.Contains(failed, "permission denied") {
		t.Fatalf("error %q", failed)
	}
}

func TestOnlyTwoDumpsRunAtOnceAndDeleteStopsOne(t *testing.T) {
	s, _, _ := newDumper(t, func(ctx context.Context, _ DumpSpec, _ io.Writer) error {
		<-ctx.Done()
		return ctx.Err()
	})
	c := rpc.Caller{User: "a"}
	start := func() (protocol.DatabasesDumpStartResult, error) {
		return s.DumpStart(context.Background(), c, protocol.DatabasesDumpStartParams{Engine: protocol.DatabaseDumpEnginePostgresql, Database: str("shop")})
	}
	first, err := start()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := start(); err != nil {
		t.Fatal(err)
	}
	if _, err := start(); err == nil {
		t.Fatal("a third dump started")
	}
	if _, err := s.DumpDelete(context.Background(), c, protocol.DatabasesDumpDeleteParams{DumpID: first.DumpID}); err != nil {
		t.Fatal(err)
	}
	// The cancelled run finishes in the background; then a slot is free.
	deadline := time.Now().Add(2 * time.Second)
	for {
		if _, err := start(); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("no slot after delete")
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestPgConnNameQuotesConnectionSettings(t *testing.T) {
	if got := pgConnName(`a' host=x \`); got != `dbname='a\' host=x \\'` {
		t.Fatalf("got %s", got)
	}
}

func TestMongoDumpOnlyWithoutALogin(t *testing.T) {
	s, _, specs := newDumper(t, func(_ context.Context, _ DumpSpec, w io.Writer) error {
		_, err := io.WriteString(w, "archive")
		return err
	})
	root := t.TempDir()
	if err := os.MkdirAll(root+"/usr/bin", 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(root+mongodumpBin, nil, 0o755); err != nil {
		t.Fatal(err)
	}
	s.Root = root
	cli := &fakeCLI{}
	s.AdminCLI = cli.run
	c := rpc.Caller{User: "a"}
	start := func(db string) (protocol.DatabasesDumpStartResult, error) {
		return s.DumpStart(context.Background(), c, protocol.DatabasesDumpStartParams{Engine: protocol.DatabaseDumpEngineMongodb, Database: str(db)})
	}
	res, err := start("shop")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(res.Filename, "shop-") || !strings.HasSuffix(res.Filename, ".archive.gz") {
		t.Fatalf("filename %q", res.Filename)
	}
	if plain, failed := readAll(t, s, c, res.DumpID); failed != "" || string(plain) != "archive" {
		t.Fatalf("got %q, error %q", plain, failed)
	}
	argv := (*specs)[0].Argv
	if argv[0] != mongodumpBin || !slices.Contains(argv, "--archive") || !slices.Contains(argv, "--db=shop") || !slices.Contains(argv, "--port=27017") {
		t.Fatalf("argv %v", argv)
	}
	for _, bad := range []string{"-x", "a/b", "a b", "$x"} {
		if _, err := start(bad); err == nil {
			t.Fatalf("%q accepted", bad)
		}
	}
	cli.locked = true
	if _, err := start("shop"); err == nil || !strings.Contains(err.Error(), "never gives mongodump a password") {
		t.Fatalf("locked: %v", err)
	}
}

func TestRedisDumpGoesThroughAPrivateFileThatIsRemoved(t *testing.T) {
	var wrote string
	s, events, specs := newDumper(t, func(_ context.Context, spec DumpSpec, w io.Writer) error {
		if w != io.Discard {
			t.Error("redis-cli's stdout is not the dump")
		}
		wrote = spec.Argv[len(spec.Argv)-1]
		info, err := os.Stat(filepath.Dir(wrote))
		if err != nil {
			return err
		}
		if info.Mode().Perm()&0o077 != 0 && runtime.GOOS != "windows" {
			t.Errorf("the RDB folder is %v, not root-only", info.Mode().Perm())
		}
		return os.WriteFile(wrote, []byte("REDIS0011 snapshot"), 0o600)
	})
	root := t.TempDir()
	if err := os.MkdirAll(root+"/usr/bin", 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(root+redisCliBin, nil, 0o755); err != nil {
		t.Fatal(err)
	}
	s.Root = root
	cli := &fakeCLI{}
	s.AdminCLI = cli.run
	c := rpc.Caller{User: "a"}
	start := func(engine protocol.DatabaseDumpEngine) (protocol.DatabasesDumpStartResult, error) {
		return s.DumpStart(context.Background(), c, protocol.DatabasesDumpStartParams{Engine: engine})
	}
	res, err := start(protocol.DatabaseDumpEngineRedis)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(res.Filename, "redis-") || !strings.HasSuffix(res.Filename, ".rdb.gz") {
		t.Fatalf("filename %q", res.Filename)
	}
	if plain, failed := readAll(t, s, c, res.DumpID); failed != "" || string(plain) != "REDIS0011 snapshot" {
		t.Fatalf("got %q, error %q", plain, failed)
	}
	argv := (*specs)[0].Argv
	if argv[0] != redisCliBin || !slices.Contains(argv, "--rdb") || !slices.Contains(argv, "6379") || !(*specs)[0].ToFile {
		t.Fatalf("spec %+v", (*specs)[0])
	}
	if _, err := os.Stat(filepath.Dir(wrote)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the RDB folder was left behind: %v", err)
	}
	if len(*events) != 1 || (*events)[0].Detail != "redis redis" {
		t.Fatalf("events %+v", *events)
	}
	// Valkey without valkey-cli uses redis-cli.
	if res, err := start(protocol.DatabaseDumpEngineValkey); err != nil || !strings.HasPrefix(res.Filename, "valkey-") {
		t.Fatalf("valkey: %v %+v", err, res)
	} else {
		readAll(t, s, c, res.DumpID)
	}
	cli.locked = true
	if _, err := start(protocol.DatabaseDumpEngineRedis); err == nil || !strings.Contains(err.Error(), "never gives redis-cli one") {
		t.Fatalf("locked: %v", err)
	}
	cli.locked = false
	if err := os.Remove(root + redisCliBin); err != nil {
		t.Fatal(err)
	}
	if _, err := start(protocol.DatabaseDumpEngineRedis); err == nil || !strings.Contains(err.Error(), "redis-tools") {
		t.Fatalf("no client: %v", err)
	}
}

func TestRedisDumpFailureLeavesNoFile(t *testing.T) {
	var wrote string
	s, _, _ := newDumper(t, func(_ context.Context, spec DumpSpec, _ io.Writer) error {
		wrote = spec.Argv[len(spec.Argv)-1]
		_ = os.WriteFile(wrote, []byte("partial"), 0o600)
		return errors.New("Error: Server closed the connection")
	})
	root := t.TempDir()
	_ = os.MkdirAll(root+"/usr/bin", 0o755)
	_ = os.WriteFile(root+valkeyCliBin, nil, 0o755)
	s.Root = root
	s.AdminCLI = (&fakeCLI{}).run
	c := rpc.Caller{User: "a"}
	res, err := s.DumpStart(context.Background(), c, protocol.DatabasesDumpStartParams{Engine: protocol.DatabaseDumpEngineValkey})
	if err != nil {
		t.Fatal(err)
	}
	if _, failed := readAll(t, s, c, res.DumpID); !strings.Contains(failed, "closed the connection") {
		t.Fatalf("error %q", failed)
	}
	if _, err := os.Stat(wrote); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("partial RDB left behind: %v", err)
	}
}
