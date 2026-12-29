package recipes

import (
	"fmt"
	"strconv"
)

// containerImage is one engine and version the database-container recipe
// can start.
type containerImage struct {
	Title string
	// Engine is the databases module's engine name, written as a label.
	Engine string
	// Ref is the official image pinned by digest: the multi-arch index, so
	// one digest serves amd64 and arm64.
	Ref  string
	Port int // inside the container
	// Data is where the engine keeps its files, the named volume's mount.
	Data string
	// Arches the image is published for; nil is amd64 and arm64.
	Arches       []string
	MinMemoryMiB int
	// Account is the admin account the password belongs to, "" for
	// engines with only a password (Redis, Valkey).
	Account string
	// Env is the non-secret environment, in order.
	Env [][2]string
	// SecretEnv is the variable the image reads the password from, set in
	// .env; SecretPrefix goes before it (Neo4j wants "neo4j/<password>").
	SecretEnv    string
	SecretPrefix string
	// Command replaces the image's, for engines configured by flags.
	Command func(memoryMiB int) []string
	// Complex: the engine refuses passwords without three kinds of
	// character (SQL Server's policy).
	Complex bool
	// Strong: all four kinds, OpenSearch's rule (checkSearchPassword).
	Strong bool
	// NoPassword: the image has no setting for a password (Cassandra's),
	// so none is written and the plan says so.
	NoPassword bool
	// MemoryEnv is environment sized from the container's memory cap: a
	// Java engine's heap.
	MemoryEnv func(memoryMiB int) [][2]string
	// MaxMapCount is the vm.max_map_count the engine needs on the host
	// (the kernel's setting is shared with containers), 0 for none.
	MaxMapCount int
}

func (i containerImage) arches() []string {
	if len(i.Arches) == 0 {
		return []string{"amd64", "arm64"}
	}
	return i.Arches
}

// Memory floors: what each engine needs to start and serve a small app.
// The search engines share their packages' floor (searchMinMemoryMiB, a
// "4 GB" server).
const (
	smallEngineMiB = 512
	javaEngineMiB  = 1024
	mssqlMiB       = 2048 // SQL Server refuses to start below 2 GB
	cassandraMiB   = 2048
)

// searchMaxMapCount is the vm.max_map_count Elasticsearch and OpenSearch
// document: they map their index files into memory, and the kernel's
// default (65530) runs out on a real index.
const searchMaxMapCount = 262144

// containerHeapShare: a Java engine's heap is 1/containerHeapShare of the
// container's memory cap; the rest is for the engine's own buffers and
// the file cache its indexes read through.
const containerHeapShare = 2

// containerImages are the choices, by option. The digests are the images'
// multi-arch indexes on the day they were pinned. To refresh one, run
//
//	docker buildx imagetools inspect postgres:17
//
// and copy the "Digest:" line, then check the release notes for a change
// in environment variables or data paths before shipping it.
var containerImages = map[string]containerImage{
	"postgres:18": postgresImage("18", "sha256:6ffe8a1f493d046f17c6ba72238347d9b9c63bf90d1dd385ecee394942eaf8bc"),
	"postgres:17": postgresImage("17", "sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57"),
	"postgres:16": postgresImage("16", "sha256:8c56a5f8982cf54400049fdfa1887ac6c3894f9a3c2e1c96646a69a7b9751084"),
	"postgres:15": postgresImage("15", "sha256:5d4ebd8c2a83b1322d09de54bbc5cf9aa452dad0437209204f6410603599b538"),
	"postgres:14": postgresImage("14", "sha256:c0e9c0e9bac7e4c1834b698217a03ee5c708de30d313c84a506972de0e24b059"),
	"mysql:8.4": {
		Title: "MySQL 8.4", Engine: "mysql", Port: 3306, Data: "/var/lib/mysql", MinMemoryMiB: smallEngineMiB,
		Ref:     "mysql:8.4@sha256:40cbe63f35f4ebcf8261d4bf3eceabce8a7d0043fef38b36315206a0c91a60ea",
		Account: "root", SecretEnv: "MYSQL_ROOT_PASSWORD",
	},
	"mariadb:11.8":  mariadbImage("11.8", "sha256:2b25eed044d8a905fc485627cd479a424b44561ae5f5a39b63cc3e89edbb20d8"),
	"mariadb:11.4":  mariadbImage("11.4", "sha256:a106fece95d9c406df814614fb6c7922df0687a04b38810c794223e12758eca0"),
	"mariadb:10.11": mariadbImage("10.11", "sha256:c337adf7a93246ddfda55015e45c8c7a0c7cb04674e4fcde7f8c471dd4f1cf71"),
	"redis:8":       redisImage("Redis 8", "redis", "redis:8@sha256:1a83f8503a70bf0197c8a1dbf96a12ade5954714e9170955cc6e9159431b7a71", "redis-server"),
	"redis:7.4":     redisImage("Redis 7.4", "redis", "redis:7.4@sha256:19f8c410eb398a34e767a57c9fd37cb9fb6e8c7b34439db8e8b856d861c10669", "redis-server"),
	"valkey:8":      redisImage("Valkey 8", "valkey", "valkey/valkey:8@sha256:77155c89fcd7fd7a2c129f308630ca0807dc152b913897c7b03e5cfc29197dc0", "valkey-server"),
	"mongo:8.0":     mongoImage("8.0", "sha256:409c6c0c62512e19f2b24460e17d5114ed147d555ef4b782d72c902cb816c81c"),
	"mongo:7.0":     mongoImage("7.0", "sha256:2e7d41a1f44c2298ee549ab9be485f1e09fc80864b39d55b2a738d7bd8651208"),
	"mssql:2022": {
		Title: "SQL Server 2022 Express", Engine: "mssql", Port: 1433, Data: "/var/opt/mssql", MinMemoryMiB: mssqlMiB,
		// Microsoft publishes it for amd64 only.
		Arches: []string{"amd64"},
		Ref:    "mcr.microsoft.com/mssql/server:2022-latest@sha256:aa8b3d8c1fcfbc2613c30c9f47df4cdb83cca7d1af3793809be23d9268dc8aff",
		// Express is the edition free for production use.
		Env:     [][2]string{{"ACCEPT_EULA", "Y"}, {"MSSQL_PID", "Express"}},
		Account: "sa", SecretEnv: "MSSQL_SA_PASSWORD", Complex: true,
	},
	"clickhouse:25.8": {
		Title: "ClickHouse 25.8", Engine: "clickhouse", Port: 8123, Data: "/var/lib/clickhouse", MinMemoryMiB: javaEngineMiB,
		Ref:     "clickhouse/clickhouse-server:25.8@sha256:0152dd511befe6a2c2ef53e930726179669b08116da78500b37c51c96ff5ee77",
		Env:     [][2]string{{"CLICKHOUSE_USER", "admin"}, {"CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT", "1"}},
		Account: "admin", SecretEnv: "CLICKHOUSE_PASSWORD",
	},
	"couchdb:3": {
		Title: "CouchDB 3", Engine: "couchdb", Port: 5984, Data: "/opt/couchdb/data", MinMemoryMiB: smallEngineMiB,
		Ref:     "couchdb:3@sha256:5f8a06dd9abc87a90bebd86aee882d402314d68ebc3149b916f82677d63ade8e",
		Env:     [][2]string{{"COUCHDB_USER", "admin"}},
		Account: "admin", SecretEnv: "COUCHDB_PASSWORD",
	},
	"influxdb:2": {
		Title: "InfluxDB 2", Engine: "influxdb", Port: 8086, Data: "/var/lib/influxdb2", MinMemoryMiB: smallEngineMiB,
		Ref: "influxdb:2@sha256:31744e294887be53884d2f1dc4b933d652c6be0517f3334171ca3be2d945b065",
		Env: [][2]string{{"DOCKER_INFLUXDB_INIT_MODE", "setup"}, {"DOCKER_INFLUXDB_INIT_USERNAME", "admin"},
			{"DOCKER_INFLUXDB_INIT_ORG", "panel"}, {"DOCKER_INFLUXDB_INIT_BUCKET", "default"}},
		Account: "admin", SecretEnv: "DOCKER_INFLUXDB_INIT_PASSWORD",
	},
	// Search engines and Cassandra (TODO.md 7.4): single node, the heap
	// sized from the memory cap, and for the search engines the host's
	// vm.max_map_count raised by a panel sysctl file.
	"elasticsearch:9": {
		Title: "Elasticsearch 9", Engine: "elasticsearch", Port: 9200, Data: "/usr/share/elasticsearch/data", MinMemoryMiB: searchMinMemoryMiB,
		Ref: "elasticsearch:9.6.0@sha256:48b1ab981c4d6b5589eece05dcb26269fd4957105adcfadfca07a2c54b3f5b68",
		// Logins on, plain HTTP: it is on 127.0.0.1 only, and apps then
		// need no CA certificate (the same as Elastic's own start-local).
		Env: [][2]string{{"discovery.type", "single-node"}, {"xpack.security.enabled", "true"},
			{"xpack.security.http.ssl.enabled", "false"}, {"xpack.license.self_generated.type", "basic"}},
		Account: "elastic", SecretEnv: "ELASTIC_PASSWORD",
		MemoryEnv: javaHeapEnv("ES_JAVA_OPTS"), MaxMapCount: searchMaxMapCount,
	},
	"opensearch:3": {
		Title: "OpenSearch 3", Engine: "opensearch", Port: 9200, Data: "/usr/share/opensearch/data", MinMemoryMiB: searchMinMemoryMiB,
		Ref: "opensearchproject/opensearch:3.10.1@sha256:e4376b22e50c281676aba06a35eefcb28c6481d956ac751c71f2a4551eb4a108",
		// The image's security plugin turns on logins and HTTPS (with its
		// demo certificate) from this password.
		Env:     [][2]string{{"discovery.type", "single-node"}},
		Account: "admin", SecretEnv: "OPENSEARCH_INITIAL_ADMIN_PASSWORD", Strong: true,
		MemoryEnv: javaHeapEnv("OPENSEARCH_JAVA_OPTS"), MaxMapCount: searchMaxMapCount,
	},
	"cassandra:5.0": {
		Title: "Cassandra 5.0", Engine: "cassandra", Port: 9042, Data: "/var/lib/cassandra", MinMemoryMiB: cassandraMiB,
		Ref:        "cassandra:5.0@sha256:f65a731d1f9cb554205ef5af05ee62b7607076b4b63e4606f52319e84b53db6f",
		Env:        [][2]string{{"CASSANDRA_CLUSTER_NAME", "panel"}},
		SecretEnv:  containerSecretEnv,
		NoPassword: true,
		MemoryEnv:  cassandraHeapEnv,
	},
	"neo4j:5": {
		Title: "Neo4j 5 Community", Engine: "neo4j", Port: 7687, Data: "/data", MinMemoryMiB: javaEngineMiB,
		Ref:     "neo4j:5-community@sha256:1d8d184679210c332c1ce719bc6b4d17dbed03ee80c419d0c10296fe6ecf3fd5",
		Account: "neo4j", SecretEnv: "NEO4J_AUTH", SecretPrefix: "neo4j/",
	},
}

func postgresImage(major, digest string) containerImage {
	// PostgreSQL 18's image keeps its data in a versioned folder below
	// /var/lib/postgresql (so pg_upgrade --link works across majors) and
	// refuses to start with a volume on the old /var/lib/postgresql/data.
	data := "/var/lib/postgresql/data"
	if n, _ := strconv.Atoi(major); n >= 18 {
		data = "/var/lib/postgresql"
	}
	return containerImage{
		Title: "PostgreSQL " + major, Engine: "postgresql", Port: 5432, Data: data, MinMemoryMiB: smallEngineMiB,
		Ref: "postgres:" + major + "@" + digest, Account: "postgres", SecretEnv: "POSTGRES_PASSWORD",
	}
}

func mariadbImage(version, digest string) containerImage {
	return containerImage{
		Title: "MariaDB " + version, Engine: "mariadb", Port: 3306, Data: "/var/lib/mysql", MinMemoryMiB: smallEngineMiB,
		Ref: "mariadb:" + version + "@" + digest, Account: "root", SecretEnv: "MARIADB_ROOT_PASSWORD",
	}
}

func mongoImage(version, digest string) containerImage {
	return containerImage{
		Title: "MongoDB " + version, Engine: "mongodb", Port: 27017, Data: "/data/db", MinMemoryMiB: javaEngineMiB,
		Ref: "mongo:" + version + "@" + digest, Env: [][2]string{{"MONGO_INITDB_ROOT_USERNAME", "admin"}},
		Account: "admin", SecretEnv: "MONGO_INITDB_ROOT_PASSWORD",
	}
}

// redisImage configures Redis or Valkey by flags: a password, data saved
// to disk (append-only file), and a memory cap that refuses writes when
// full rather than evicting keys an app stored on purpose. The server
// command must come first: the image's entrypoint only drops root for it.
func redisImage(title, engine, ref, server string) containerImage {
	return containerImage{
		Title: title, Engine: engine, Ref: ref, Port: 6379, Data: "/data", MinMemoryMiB: smallEngineMiB,
		SecretEnv: containerSecretEnv,
		Command: func(memoryMiB int) []string {
			// Three quarters of the container's cap: Redis needs room
			// above maxmemory for rewrites and client buffers.
			maxMemory := strconv.Itoa(memoryMiB*3/4) + "mb"
			// ${...} is filled in by Compose from .env when it starts the
			// container, so compose.yaml itself never holds the password.
			return []string{server, "--requirepass", "${" + containerSecretEnv + "}", "--appendonly", "yes",
				"--maxmemory", maxMemory, "--maxmemory-policy", "noeviction"}
		},
	}
}

// containerHeapMiB is a Java engine's heap in a container capped at
// memoryMiB.
func containerHeapMiB(memoryMiB int) int {
	return max(memoryMiB/containerHeapShare/containerMemoryRounds*containerMemoryRounds, containerMemoryRounds)
}

// javaHeapEnv sets the heap through the image's JVM options variable,
// both ends alike so it never resizes.
func javaHeapEnv(name string) func(int) [][2]string {
	return func(memoryMiB int) [][2]string {
		heap := containerHeapMiB(memoryMiB)
		return [][2]string{{name, fmt.Sprintf("-Xms%dm -Xmx%dm", heap, heap)}}
	}
}

// cassandraHeapEnv: Cassandra's start script wants both or neither; the
// young generation is a quarter of the heap.
func cassandraHeapEnv(memoryMiB int) [][2]string {
	heap := containerHeapMiB(memoryMiB)
	return [][2]string{{"MAX_HEAP_SIZE", strconv.Itoa(heap) + "M"}, {"HEAP_NEWSIZE", strconv.Itoa(heap/4) + "M"}}
}
