package databases

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"panel/helper/internal/protocol"
	"panel/helper/internal/recipes"
	"panel/helper/internal/rpc"
)

const dpkgFixture = `Package: postgresql-16
Status: install ok installed
Version: 16.4-0ubuntu0.24.04.2

Package: mariadb-server-core
Status: install ok installed
Version: 1:10.11.6-0+deb12u1

Package: redis-server
Status: deinstall ok config-files
Version: 5:7.0.15-1

Package: valkey-server
Status: install ok installed
Version: 8.0.2+dfsg1-1
`

func TestParseDpkgStatusKeepsInstalledOnly(t *testing.T) {
	pkgs := ParseDpkgStatus([]byte(dpkgFixture))
	if pkgs["postgresql-16"] != "16.4-0ubuntu0.24.04.2" || pkgs["mariadb-server-core"] == "" {
		t.Fatalf("pkgs = %v", pkgs)
	}
	if _, ok := pkgs["redis-server"]; ok {
		t.Fatal("removed package counted as installed")
	}
}

func TestUpstreamVersion(t *testing.T) {
	for in, want := range map[string]string{
		"1:10.11.6-0+deb12u1":   "10.11.6",
		"5:7.0.15-1":            "7.0.15",
		"16.4-0ubuntu0.24.04.2": "16.4",
		"8.0.2+dfsg1-1":         "8.0.2",
		"7.0.12":                "7.0.12",
		"":                      "",
	} {
		if got := UpstreamVersion(in); got != want {
			t.Errorf("UpstreamVersion(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestEngineOf(t *testing.T) {
	pkgs := ParseDpkgStatus([]byte(dpkgFixture))
	cases := []struct {
		comm, cmdline string
		want          protocol.DatabaseEngine
	}{
		{"postgres", "/usr/lib/postgresql/16/bin/postgres -D /var/lib/postgresql/16/main", protocol.DatabaseEnginePostgresql},
		{"mysqld", "/usr/sbin/mysqld", protocol.DatabaseEngineMariadb}, // MariaDB is installed
		{"mariadbd", "/usr/sbin/mariadbd", protocol.DatabaseEngineMariadb},
		{"valkey-server", "valkey-server 127.0.0.1:6379", protocol.DatabaseEngineValkey},
		{"clickhouse-serv", "/usr/bin/clickhouse-server --config=/etc/clickhouse-server/config.xml", protocol.DatabaseEngineClickhouse},
		{"java", "/usr/share/elasticsearch/jdk/bin/java -cp ... org.elasticsearch.bootstrap.Elasticsearch", protocol.DatabaseEngineElasticsearch},
		{"java", "java -cp org.apache.cassandra.service.CassandraDaemon", protocol.DatabaseEngineCassandra},
		{"beam.smp", "/opt/couchdb/bin/../erts/bin/beam.smp -- -root /opt/couchdb", protocol.DatabaseEngineCouchdb},
	}
	for _, c := range cases {
		got, ok := engineOf(c.comm, c.cmdline, pkgs)
		if !ok || got != c.want {
			t.Errorf("engineOf(%q) = %q %v, want %q", c.comm, got, ok, c.want)
		}
	}
	if _, ok := engineOf("java", "java -jar app.jar", pkgs); ok {
		t.Error("an unrelated Java app counted as a database")
	}
	if got, _ := engineOf("mysqld", "", map[string]string{}); got != protocol.DatabaseEngineMysql {
		t.Errorf("mysqld without MariaDB = %q", got)
	}
}

func TestFromProcesses(t *testing.T) {
	pkgs := ParseDpkgStatus([]byte(dpkgFixture))
	ports := []recipes.ListeningPort{
		{Port: 5432, Address: "127.0.0.1", PIDs: []int{10}},
		{Port: 5432, Address: "::1", PIDs: []int{10}},
		{Port: 3306, Address: "0.0.0.0", PIDs: []int{20}},
		{Port: 3000, Address: "0.0.0.0", PIDs: []int{30}},
		{Port: 6379, Address: "127.0.0.1", PIDs: []int{40}},
	}
	procs := []recipes.ProcessInfo{
		{PID: 10, User: "postgres", Comm: "postgres", Cmdline: "/usr/lib/postgresql/16/bin/postgres -D /var/lib/postgresql/16/main"},
		{PID: 20, User: "mysql", Comm: "mariadbd", Cmdline: "/usr/sbin/mariadbd"},
		{PID: 30, User: "alice", Comm: "node", Cmdline: "node server.js"},
		{PID: 40, User: "999", Comm: "redis-server", InContainer: true},
	}
	got := FromProcesses(ports, procs, pkgs)
	if len(got) != 2 {
		t.Fatalf("got %d databases: %+v", len(got), got)
	}
	pg, my := got[0], got[1]
	if pg.Engine != protocol.DatabaseEnginePostgresql || pg.Host != "127.0.0.1" || pg.Port != 5432 || pg.Version != "16.4" || pg.Owner != "postgres" {
		t.Errorf("postgres = %+v", pg)
	}
	if my.Engine != protocol.DatabaseEngineMariadb || my.Host != "127.0.0.1" || my.Version != "10.11.6" {
		t.Errorf("mariadb = %+v", my)
	}
}

func TestFromDocker(t *testing.T) {
	out := `{"Names":"shop-db-1","Image":"postgres:16-alpine","State":"running","Ports":"0.0.0.0:5433->5432/tcp, [::]:5433->5432/tcp"}
{"Names":"cache","Image":"redis/redis-stack:latest","State":"running","Ports":"127.0.0.1:8001->8001/tcp, 127.0.0.1:6380->6379/tcp"}
{"Names":"old","Image":"mysql:8","State":"exited","Ports":""}
{"Names":"hidden","Image":"mongo:7","State":"running","Ports":"27017/tcp"}
{"Names":"web","Image":"nginx:1.27","State":"running","Ports":"0.0.0.0:80->80/tcp"}
{"Names":"sql","Image":"mcr.microsoft.com/mssql/server:2022-latest","State":"running","Ports":"127.0.0.1:1433->1433/tcp"}
{"Names":"panel-db-cache-db-1","Image":"redis:8@sha256:1a83","State":"running","Ports":"127.0.0.1:6381->6379/tcp","Labels":"com.docker.compose.project=panel-db-cache,panel.managed=database-container"}`
	got := FromDocker([]byte(out))
	if len(got) != 4 {
		t.Fatalf("got %+v", got)
	}
	if got[0].Engine != protocol.DatabaseEnginePostgresql || got[0].Port != 5433 || got[0].Host != "127.0.0.1" || got[0].Version != "16" || got[0].Container != "shop-db-1" {
		t.Errorf("postgres = %+v", got[0])
	}
	if got[1].Engine != protocol.DatabaseEngineRedis || got[1].Port != 6380 || got[1].Version != "" {
		t.Errorf("redis picked the wrong port: %+v", got[1])
	}
	if got[2].Engine != protocol.DatabaseEngineMssql || got[2].Version != "2022" || got[2].InstalledByPanel {
		t.Errorf("mssql = %+v", got[2])
	}
	if got[3].Port != 6381 || got[3].Version != "8" || !got[3].InstalledByPanel {
		t.Errorf("the panel's own container = %+v", got[3])
	}
}

func writeFile(t *testing.T, path string, data []byte) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0o644); err != nil {
		t.Fatal(err)
	}
}

func sqliteBytes() []byte { return append(append([]byte{}, sqliteMagic...), make([]byte, 84)...) }

func TestDiscoverFindsSQLiteFiles(t *testing.T) {
	root := t.TempDir()
	writeFile(t, root+"/var/www/shop/db.sqlite3", sqliteBytes())
	writeFile(t, root+"/var/www/shop/notes.db", []byte("not a database at all"))
	writeFile(t, root+"/var/www/shop/node_modules/pkg/test.db", sqliteBytes())
	writeFile(t, root+"/var/www/shop/data.json", sqliteBytes())
	writeFile(t, root+"/var/www/a/b/c/d/e/f/g/deep.db", sqliteBytes())
	s := &Service{Root: root, ScanRoots: []string{"/var/www"}, LookupUser: func(uint32) (string, string, error) { return "alice", "/home/alice", nil }}
	res, err := s.Discover(context.Background(), rpc.Caller{}, rpc.NoParams{})
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Databases) != 1 {
		t.Fatalf("got %+v", res.Databases)
	}
	d := res.Databases[0]
	if d.Engine != protocol.DatabaseEngineSqlite || d.Path != "/var/www/shop/db.sqlite3" || d.Owner != "alice" || d.Source != protocol.DiscoveredDatabaseSourceFile {
		t.Errorf("sqlite = %+v", d)
	}
}

func TestDiscoverWithNothingIsAnEmptyList(t *testing.T) {
	s := &Service{Root: t.TempDir(), ScanRoots: []string{"/srv"}}
	res, err := s.Discover(context.Background(), rpc.Caller{}, rpc.NoParams{})
	if err != nil || res.Databases == nil || len(res.Databases) != 0 {
		t.Fatalf("res = %+v, err = %v", res, err)
	}
}
