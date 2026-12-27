package databases

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"

	"panel/helper/internal/protocol"
	"panel/helper/internal/recipes"
	"panel/helper/internal/rpc"
)

// DefaultScanRoots are where apps keep their files on servers the panel
// sets up (/var/www for Apps) and the other usual places.
var DefaultScanRoots = []string{"/var/www", "/srv", "/home"}

const (
	// scanMaxDepth and scanMaxEntries bound the SQLite search: a home
	// folder can hold millions of files, and discovery runs on page load.
	scanMaxDepth   = 6
	scanMaxEntries = 20000
	dpkgStatus     = "/var/lib/dpkg/status"
)

// sqliteMagic starts every SQLite 3 database file.
var sqliteMagic = []byte("SQLite format 3\x00")

// sqliteExts are the names SQLite files go by (Rails, Django, Prisma,
// Laravel...). Only these are opened, so the scan never reads arbitrary
// files as root.
var sqliteExts = map[string]bool{".db": true, ".sqlite": true, ".sqlite3": true, ".db3": true, ".s3db": true, ".sl3": true}

// skipDirs hold no app data worth finding and most of a folder's files.
var skipDirs = map[string]bool{"node_modules": true, ".git": true, ".cache": true, ".npm": true, ".nvm": true, "vendor": true, ".venv": true, "venv": true, "__pycache__": true}

// Discover lists the databases on this server. Each part is best effort:
// a missing Docker or an unreadable folder leaves that part out rather
// than failing the page.
func (s *Service) Discover(ctx context.Context, _ rpc.Caller, _ rpc.NoParams) (protocol.DatabasesDiscoverResult, error) {
	pkgs := s.packages()
	installed := map[protocol.DatabaseEngine]bool{}
	if s.PanelInstalled != nil {
		installed = s.PanelInstalled()
	}
	var found []protocol.DiscoveredDatabase
	var ports []recipes.ListeningPort
	var procs []recipes.ProcessInfo
	if s.Listening != nil {
		ports, _ = s.Listening(ctx)
	}
	if s.Processes != nil {
		procs, _ = s.Processes(ctx)
	}
	for _, d := range FromProcesses(ports, procs, pkgs) {
		d.InstalledByPanel = installed[d.Engine]
		d.Socket = s.socketFor(d.Engine, d.Port)
		found = append(found, d)
	}
	found = append(found, s.socketOnly(found, pkgs, installed)...)
	if s.DockerPS != nil {
		if out, err := s.DockerPS(ctx); err == nil {
			found = append(found, FromDocker(out)...)
		}
	}
	found = append(found, s.sqliteFiles()...)
	if found == nil {
		found = []protocol.DiscoveredDatabase{}
	}
	return protocol.DatabasesDiscoverResult{Databases: found}, nil
}

// engineOf names the engine a process is, from its short name and
// command line. Java and Erlang servers are told apart by their class
// path or release name.
func engineOf(comm, cmdline string, pkgs map[string]string) (protocol.DatabaseEngine, bool) {
	switch comm {
	case "postgres", "postmaster":
		return protocol.DatabaseEnginePostgresql, true
	case "mariadbd":
		return protocol.DatabaseEngineMariadb, true
	case "mysqld":
		// MariaDB before 10.5 still runs as mysqld.
		if hasPackage(pkgs, "mariadb-server") {
			return protocol.DatabaseEngineMariadb, true
		}
		return protocol.DatabaseEngineMysql, true
	case "redis-server":
		return protocol.DatabaseEngineRedis, true
	case "valkey-server":
		return protocol.DatabaseEngineValkey, true
	case "mongod":
		return protocol.DatabaseEngineMongodb, true
	case "memcached":
		return protocol.DatabaseEngineMemcached, true
	case "influxd":
		return protocol.DatabaseEngineInfluxdb, true
	case "sqlservr":
		return protocol.DatabaseEngineMssql, true
	case "scylla":
		// ScyllaDB speaks Cassandra's protocol.
		return protocol.DatabaseEngineCassandra, true
	}
	switch {
	// The kernel cuts comm to 15 characters: "clickhouse-serv".
	case strings.HasPrefix(comm, "clickhouse"):
		return protocol.DatabaseEngineClickhouse, true
	case comm == "java" && strings.Contains(cmdline, "org.elasticsearch."):
		return protocol.DatabaseEngineElasticsearch, true
	case comm == "java" && strings.Contains(cmdline, "org.opensearch."):
		return protocol.DatabaseEngineOpensearch, true
	case comm == "java" && strings.Contains(cmdline, "org.apache.cassandra."):
		return protocol.DatabaseEngineCassandra, true
	case comm == "java" && strings.Contains(cmdline, "org.neo4j."):
		return protocol.DatabaseEngineNeo4J, true
	case comm == "beam.smp" && strings.Contains(cmdline, "couchdb"):
		return protocol.DatabaseEngineCouchdb, true
	}
	return "", false
}

// FromProcesses matches listening TCP ports to the database servers that
// hold them. Processes inside containers are left to FromDocker, which
// knows the published port.
func FromProcesses(ports []recipes.ListeningPort, procs []recipes.ProcessInfo, pkgs map[string]string) []protocol.DiscoveredDatabase {
	byPID := map[int]recipes.ProcessInfo{}
	for _, p := range procs {
		byPID[p.PID] = p
	}
	type key struct {
		engine protocol.DatabaseEngine
		port   int
	}
	seen := map[key]int{}
	var out []protocol.DiscoveredDatabase
	for _, lp := range ports {
		for _, pid := range lp.PIDs {
			p, ok := byPID[pid]
			if !ok || p.InContainer {
				continue
			}
			eng, ok := engineOf(p.Comm, p.Cmdline, pkgs)
			if !ok {
				continue
			}
			k := key{eng, lp.Port}
			host := connectHost(lp.Address)
			if i, dup := seen[k]; dup {
				// Listening on both IPv4 and IPv6: prefer the IPv4 loopback.
				if host == "127.0.0.1" {
					out[i].Host = host
				}
				break
			}
			seen[k] = len(out)
			out = append(out, protocol.DiscoveredDatabase{
				Engine: eng, Version: versionOf(eng, p.Cmdline, pkgs), Host: host, Port: lp.Port,
				Owner: p.User, Source: protocol.DiscoveredDatabaseSourceProcess,
			})
			break
		}
	}
	return out
}

// connectHost is the address to reach a listener at: a wildcard listener
// is reached on the loopback, which never leaves the machine.
func connectHost(addr string) string {
	switch strings.Trim(addr, "[]") {
	case "", "*", "0.0.0.0", "::":
		return "127.0.0.1"
	}
	return strings.Trim(addr, "[]")
}

// enginePackages are the Debian/Ubuntu packages that carry each engine,
// as name prefixes (MariaDB's core package is versioned on older systems).
var enginePackages = map[protocol.DatabaseEngine][]string{
	protocol.DatabaseEngineMariadb:       {"mariadb-server-core", "mariadb-server"},
	protocol.DatabaseEngineMysql:         {"mysql-server-core", "mysql-community-server-core", "mysql-server"},
	protocol.DatabaseEngineRedis:         {"redis-server"},
	protocol.DatabaseEngineValkey:        {"valkey-server"},
	protocol.DatabaseEngineMongodb:       {"mongodb-org-server"},
	protocol.DatabaseEngineMemcached:     {"memcached"},
	protocol.DatabaseEngineClickhouse:    {"clickhouse-server"},
	protocol.DatabaseEngineElasticsearch: {"elasticsearch"},
	protocol.DatabaseEngineOpensearch:    {"opensearch"},
	protocol.DatabaseEngineCouchdb:       {"couchdb"},
	protocol.DatabaseEngineInfluxdb:      {"influxdb2", "influxdb"},
	protocol.DatabaseEngineNeo4J:         {"neo4j"},
	protocol.DatabaseEngineCassandra:     {"cassandra", "scylla-server"},
	protocol.DatabaseEngineMssql:         {"mssql-server"},
}

// packageVersion reads the engine's version from dpkg's records: no login
// and nothing run, so it works before the panel has an account.
func packageVersion(eng protocol.DatabaseEngine, pkgs map[string]string) string {
	names := make([]string, 0, len(pkgs))
	for n := range pkgs {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, prefix := range enginePackages[eng] {
		for _, n := range names {
			if n == prefix || strings.HasPrefix(n, prefix+"-") {
				return UpstreamVersion(pkgs[n])
			}
		}
	}
	return ""
}

func hasPackage(pkgs map[string]string, prefix string) bool {
	for n := range pkgs {
		if n == prefix || strings.HasPrefix(n, prefix+"-") {
			return true
		}
	}
	return false
}

// upstreamPattern is the leading dotted number of a version.
var upstreamPattern = regexp.MustCompile(`^[0-9]+(\.[0-9]+)*`)

// UpstreamVersion turns a Debian version ("1:10.11.6-0+deb12u1") into the
// engine's own ("10.11.6").
func UpstreamVersion(v string) string {
	if _, rest, ok := strings.Cut(v, ":"); ok {
		v = rest
	}
	return upstreamPattern.FindString(v)
}

// ParseDpkgStatus maps each installed package to its version.
func ParseDpkgStatus(data []byte) map[string]string {
	out := map[string]string{}
	var name, version, status string
	flush := func() {
		if name != "" && strings.HasSuffix(status, " installed") {
			out[name] = version
		}
		name, version, status = "", "", ""
	}
	sc := bufio.NewScanner(bytes.NewReader(data))
	sc.Buffer(make([]byte, 64<<10), 1<<20)
	for sc.Scan() {
		line := sc.Text()
		switch {
		case line == "":
			flush()
		case strings.HasPrefix(line, "Package: "):
			name = strings.TrimPrefix(line, "Package: ")
		case strings.HasPrefix(line, "Version: "):
			version = strings.TrimPrefix(line, "Version: ")
		case strings.HasPrefix(line, "Status: "):
			status = strings.TrimPrefix(line, "Status: ")
		}
	}
	flush()
	return out
}

func (s *Service) packages() map[string]string {
	data, err := os.ReadFile(s.Root + dpkgStatus)
	if err != nil {
		return map[string]string{}
	}
	return ParseDpkgStatus(data)
}

// pgBinMajor finds the major version in Debian's layout,
// /usr/lib/postgresql/16/bin/postgres.
var pgBinMajor = regexp.MustCompile(`/usr/lib/postgresql/([0-9]+)/bin/`)

// versionOf is the engine's version. Several PostgreSQL majors can run
// side by side on Debian, one package each, so its major comes from the
// binary path of the process holding the port.
func versionOf(eng protocol.DatabaseEngine, cmdline string, pkgs map[string]string) string {
	if eng != protocol.DatabaseEnginePostgresql {
		return packageVersion(eng, pkgs)
	}
	m := pgBinMajor.FindStringSubmatch(cmdline)
	if m == nil {
		return ""
	}
	if v, ok := pkgs["postgresql-"+m[1]]; ok {
		return UpstreamVersion(v)
	}
	return m[1]
}

// socketFor is the engine's Unix socket in the Debian packages' places,
// when it exists. PostgreSQL's is left out: Debian's pg_hba.conf lets a
// socket login in only as the matching system account (peer), which the
// API's account never is, so the panel connects over TCP instead.
func (s *Service) socketFor(eng protocol.DatabaseEngine, port int) string {
	var candidates []string
	switch eng {
	case protocol.DatabaseEngineMysql, protocol.DatabaseEngineMariadb:
		candidates = []string{"/run/mysqld/mysqld.sock", "/var/run/mysqld/mysqld.sock"}
	case protocol.DatabaseEngineRedis:
		candidates = []string{"/run/redis/redis-server.sock", "/run/redis/redis.sock"}
	case protocol.DatabaseEngineValkey:
		candidates = []string{"/run/valkey/valkey-server.sock", "/run/valkey/valkey.sock"}
	}
	for _, c := range candidates {
		if fi, err := os.Stat(s.Root + c); err == nil && fi.Mode()&fs.ModeSocket != 0 {
			return c
		}
	}
	return ""
}

// socketOnly finds MySQL/MariaDB listening only on its socket
// (skip-networking), which ss -lt doesn't show.
func (s *Service) socketOnly(have []protocol.DiscoveredDatabase, pkgs map[string]string, installed map[protocol.DatabaseEngine]bool) []protocol.DiscoveredDatabase {
	for _, d := range have {
		if d.Engine == protocol.DatabaseEngineMysql || d.Engine == protocol.DatabaseEngineMariadb {
			return nil
		}
	}
	eng := protocol.DatabaseEngineMysql
	if hasPackage(pkgs, "mariadb-server") {
		eng = protocol.DatabaseEngineMariadb
	}
	sock := s.socketFor(eng, 0)
	if sock == "" {
		return nil
	}
	return []protocol.DiscoveredDatabase{{
		Engine: eng, Version: packageVersion(eng, pkgs), Socket: sock, Owner: "mysql",
		Source: protocol.DiscoveredDatabaseSourceProcess, InstalledByPanel: installed[eng],
	}}
}

// imageEngines maps an image's repository name (without registry or tag)
// to its engine.
var imageEngines = map[string]protocol.DatabaseEngine{
	"postgres": protocol.DatabaseEnginePostgresql, "postgis/postgis": protocol.DatabaseEnginePostgresql,
	"timescale/timescaledb": protocol.DatabaseEnginePostgresql, "pgvector/pgvector": protocol.DatabaseEnginePostgresql,
	"supabase/postgres": protocol.DatabaseEnginePostgresql, "bitnami/postgresql": protocol.DatabaseEnginePostgresql,
	"mysql": protocol.DatabaseEngineMysql, "percona": protocol.DatabaseEngineMysql, "bitnami/mysql": protocol.DatabaseEngineMysql,
	"mariadb": protocol.DatabaseEngineMariadb, "bitnami/mariadb": protocol.DatabaseEngineMariadb,
	"redis": protocol.DatabaseEngineRedis, "redis/redis-stack": protocol.DatabaseEngineRedis, "redis/redis-stack-server": protocol.DatabaseEngineRedis,
	"bitnami/redis": protocol.DatabaseEngineRedis, "eqalpha/keydb": protocol.DatabaseEngineRedis,
	"docker.dragonflydb.io/dragonflydb/dragonfly": protocol.DatabaseEngineRedis,
	"valkey/valkey": protocol.DatabaseEngineValkey, "bitnami/valkey": protocol.DatabaseEngineValkey,
	"mongo": protocol.DatabaseEngineMongodb, "mongodb/mongodb-community-server": protocol.DatabaseEngineMongodb, "bitnami/mongodb": protocol.DatabaseEngineMongodb,
	"memcached": protocol.DatabaseEngineMemcached, "bitnami/memcached": protocol.DatabaseEngineMemcached,
	"clickhouse/clickhouse-server": protocol.DatabaseEngineClickhouse, "clickhouse": protocol.DatabaseEngineClickhouse,
	"elasticsearch": protocol.DatabaseEngineElasticsearch, "elasticsearch/elasticsearch": protocol.DatabaseEngineElasticsearch,
	"opensearchproject/opensearch": protocol.DatabaseEngineOpensearch,
	"couchdb":                      protocol.DatabaseEngineCouchdb, "apache/couchdb": protocol.DatabaseEngineCouchdb,
	"influxdb": protocol.DatabaseEngineInfluxdb, "neo4j": protocol.DatabaseEngineNeo4J,
	"cassandra": protocol.DatabaseEngineCassandra, "scylladb/scylla": protocol.DatabaseEngineCassandra,
	"mssql/server": protocol.DatabaseEngineMssql,
}

// enginePorts are each engine's default port inside its container, to
// pick the right one when a container publishes several.
var enginePorts = map[protocol.DatabaseEngine]int{
	protocol.DatabaseEnginePostgresql: 5432, protocol.DatabaseEngineMysql: 3306, protocol.DatabaseEngineMariadb: 3306,
	protocol.DatabaseEngineRedis: 6379, protocol.DatabaseEngineValkey: 6379, protocol.DatabaseEngineMongodb: 27017,
	protocol.DatabaseEngineMemcached: 11211, protocol.DatabaseEngineClickhouse: 8123, protocol.DatabaseEngineElasticsearch: 9200,
	protocol.DatabaseEngineOpensearch: 9200, protocol.DatabaseEngineCouchdb: 5984, protocol.DatabaseEngineInfluxdb: 8086,
	protocol.DatabaseEngineNeo4J: 7687, protocol.DatabaseEngineCassandra: 9042, protocol.DatabaseEngineMssql: 1433,
}

// imageName splits "docker.io/library/postgres:16-alpine" into the
// repository ("postgres") and the tag ("16-alpine").
func imageName(image string) (repo, tag string) {
	image, _, _ = strings.Cut(image, "@")
	if i := strings.LastIndex(image, ":"); i > strings.LastIndex(image, "/") {
		image, tag = image[:i], image[i+1:]
	}
	for _, prefix := range []string{"docker.io/library/", "docker.io/", "index.docker.io/", "mcr.microsoft.com/", "docker.elastic.co/", "quay.io/"} {
		image = strings.TrimPrefix(image, prefix)
	}
	return strings.TrimPrefix(image, "library/"), tag
}

// panelContainerLabel marks the containers the database-container recipe
// started (recipes/database_container.go).
const panelContainerLabel = "panel.managed=database-container"

// panelContainer reads docker ps's "key=value,key=value" labels.
func panelContainer(labels string) bool {
	return slices.Contains(strings.Split(labels, ","), panelContainerLabel)
}

// dockerPortPattern reads one published port: "127.0.0.1:5433->5432/tcp".
var dockerPortPattern = regexp.MustCompile(`^(.*):(\d{1,5})->(\d{1,5})/tcp$`)

// FromDocker lists running database containers with a port published on
// the host. One without a published port can't be reached from the API.
func FromDocker(out []byte) []protocol.DiscoveredDatabase {
	var list []protocol.DiscoveredDatabase
	for _, line := range strings.Split(string(out), "\n") {
		var c struct{ Names, Image, State, Ports, Labels string }
		if json.Unmarshal([]byte(line), &c) != nil || c.State != "running" {
			continue
		}
		repo, tag := imageName(c.Image)
		eng, ok := imageEngines[repo]
		if !ok {
			continue
		}
		host, port := "", 0
		for _, p := range strings.Split(c.Ports, ",") {
			m := dockerPortPattern.FindStringSubmatch(strings.TrimSpace(p))
			if m == nil {
				continue
			}
			hp, _ := strconv.Atoi(m[2])
			cp, _ := strconv.Atoi(m[3])
			if port == 0 || cp == enginePorts[eng] {
				host, port = connectHost(m[1]), hp
			}
			if cp == enginePorts[eng] {
				break
			}
		}
		if port == 0 {
			continue
		}
		list = append(list, protocol.DiscoveredDatabase{
			Engine: eng, Version: upstreamPattern.FindString(tag), Host: host, Port: port,
			Source: protocol.DiscoveredDatabaseSourceDocker, Container: c.Names,
			InstalledByPanel: panelContainer(c.Labels),
		})
	}
	return list
}

// sqliteFiles walks the scan roots for SQLite files. WalkDir never
// follows symbolic links, so the walk stays inside the roots.
func (s *Service) sqliteFiles() []protocol.DiscoveredDatabase {
	var out []protocol.DiscoveredDatabase
	entries := 0
	for _, root := range s.scanRoots() {
		base := s.Root + root
		_ = filepath.WalkDir(base, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				if d != nil && d.IsDir() {
					return fs.SkipDir
				}
				return nil
			}
			entries++
			if entries > scanMaxEntries {
				return fs.SkipAll
			}
			rel, _ := filepath.Rel(base, p)
			depth := 0
			if rel != "." {
				depth = strings.Count(filepath.ToSlash(rel), "/") + 1
			}
			if d.IsDir() {
				if skipDirs[d.Name()] || depth > scanMaxDepth {
					return fs.SkipDir
				}
				return nil
			}
			if !d.Type().IsRegular() || !sqliteExts[strings.ToLower(filepath.Ext(d.Name()))] {
				return nil
			}
			full := filepath.ToSlash(filepath.Join(root, rel))
			uid, ok := s.sqliteFile(p)
			if !ok {
				return nil
			}
			owner := strconv.FormatUint(uint64(uid), 10)
			if name, _, err := s.lookupUser(uid); err == nil {
				owner = name
			}
			out = append(out, protocol.DiscoveredDatabase{
				Engine: protocol.DatabaseEngineSqlite, Path: full, Owner: owner,
				Source: protocol.DiscoveredDatabaseSourceFile,
			})
			return nil
		})
	}
	return out
}

// sqliteFile reads the header of p (opened without following a link) and
// returns its owner's uid when it is a SQLite database.
func (s *Service) sqliteFile(p string) (uint32, bool) {
	f, err := openNoFollow(p)
	if err != nil {
		return 0, false
	}
	defer func() { _ = f.Close() }()
	head := make([]byte, len(sqliteMagic))
	if n, _ := f.Read(head); n != len(head) || !bytes.Equal(head, sqliteMagic) {
		return 0, false
	}
	fi, err := f.Stat()
	if err != nil || !fi.Mode().IsRegular() {
		return 0, false
	}
	return fileUID(fi), true
}
