package recipes

import (
	"context"
	"errors"
	"io"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// containerMachine is a server with Docker, Compose and 4 GB of RAM.
type containerMachine struct {
	*fakeProber
	mem        int64
	listening  []ListeningPort
	containers []ContainerInfo
	links      map[string]bool
	dirs       map[string]bool
}

func newContainerMachine() *containerMachine {
	m := &containerMachine{fakeProber: emptyMachine(), mem: 4 << 30,
		links: map[string]bool{containerPlugins[0]: true}, dirs: map[string]bool{}}
	m.packages["docker-ce"] = true
	return m
}

func (m *containerMachine) Swap(context.Context) (SwapState, error) {
	return SwapState{MemBytes: m.mem}, nil
}
func (m *containerMachine) Listening(context.Context) ([]ListeningPort, error) {
	return m.listening, nil
}
func (m *containerMachine) Containers(context.Context) ([]ContainerInfo, error) {
	return m.containers, nil
}
func (m *containerMachine) Readlink(_ context.Context, p string) (string, bool, error) {
	return "", m.links[p], nil
}
func (m *containerMachine) DirInfo(_ context.Context, p string) (DirInfo, error) {
	return DirInfo{Exists: m.dirs[p]}, nil
}

const containerPassword = "Correct-Horse-42"

func containerInputs(image string) map[string]any {
	return map[string]any{"image": image, "name": "shop-db", "password": containerPassword}
}

var digestRef = regexp.MustCompile(`^[a-z0-9./-]+:[a-z0-9.-]+@sha256:[0-9a-f]{64}$`)

func TestEveryContainerImageIsPinnedAndOffered(t *testing.T) {
	c, err := LoadCatalog()
	if err != nil {
		t.Fatal(err)
	}
	r, _ := c.Get("database-container")
	offered := r.Inputs[0].Options
	for key, img := range containerImages {
		if !digestRef.MatchString(img.Ref) {
			t.Errorf("%s: %q isn't pinned by digest", key, img.Ref)
		}
		if !slices.Contains(offered, key) {
			t.Errorf("%s isn't offered in the recipe", key)
		}
		if img.Port == 0 || img.Data == "" || (img.SecretEnv == "" && !img.NoPassword) || img.MinMemoryMiB == 0 || img.Engine == "" {
			t.Errorf("%s is incomplete: %+v", key, img)
		}
	}
	if len(offered) != len(containerImages) {
		t.Errorf("the recipe offers %d images, the helper knows %d", len(offered), len(containerImages))
	}
}

func TestDatabaseContainerNeedsDockerAndCompose(t *testing.T) {
	var blocked *BlockedError
	m := newContainerMachine()
	delete(m.packages, "docker-ce")
	if _, err := plan(t, "database-container", containerInputs("postgres:17"), m); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "Docker isn't installed") {
		t.Fatalf("no Docker: %v", err)
	}
	m.packages["docker.io"] = true
	m.links = map[string]bool{}
	if _, err := plan(t, "database-container", containerInputs("postgres:17"), m); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "Compose") {
		t.Fatalf("no Compose: %v", err)
	}
	m.links[containerPlugins[1]] = true
	if _, err := plan(t, "database-container", containerInputs("postgres:17"), m); err != nil {
		t.Fatalf("docker.io with Compose: %v", err)
	}
}

func TestDatabaseContainerRefusesWhatTheServerCantRun(t *testing.T) {
	var blocked *BlockedError
	m := newContainerMachine()
	saved := goArch
	defer func() { goArch = saved }()
	goArch = "arm64"
	if _, err := plan(t, "database-container", containerInputs("mssql:2022"), m); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "amd64") {
		t.Fatalf("SQL Server on arm64: %v", err)
	}
	goArch = "amd64"
	m.mem = 1 << 30
	if _, err := plan(t, "database-container", containerInputs("mssql:2022"), m); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "2048 MB") {
		t.Fatalf("SQL Server with 1 GB: %v", err)
	}
	m.mem = 4 << 30
	in := containerInputs("mssql:2022")
	in["password"] = "alllowercaseletters"
	var bad InputErrors
	if _, err := plan(t, "database-container", in, m); !errors.As(err, &bad) || bad[0].Field != "password" {
		t.Fatalf("SQL Server's password policy: %v", err)
	}
	in["password"] = "has a space in it"
	if _, err := plan(t, "database-container", in, m); !errors.As(err, &bad) {
		t.Fatalf("a password .env can't hold: %v", err)
	}
}

func TestDatabaseContainerPlan(t *testing.T) {
	m := newContainerMachine()
	m.listening = []ListeningPort{{Port: 5432, Address: "127.0.0.1"}}
	m.containers = []ContainerInfo{{Name: "other", Ports: []int{5433}}}
	p, err := plan(t, "database-container", containerInputs("postgres:17"), m)
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Changes) != 1 {
		t.Fatalf("changes: %+v", p.Changes)
	}
	c := p.Changes[0]
	want := ContainerChange{Name: "shop-db", Image: "postgres:17", Port: 5434, MemoryMiB: 2048}
	if c.Container == nil || *c.Container != want || c.Secret != containerPassword {
		t.Fatalf("change: %+v %+v", c, c.Container)
	}
	if strings.Contains(c.Summary, containerPassword) {
		t.Fatal("the password is in the summary")
	}

	in := containerInputs("postgres:17")
	in["port"] = float64(5432)
	var bad InputErrors
	if _, err := plan(t, "database-container", in, m); !errors.As(err, &bad) || bad[0].Field != "port" {
		t.Fatalf("a taken port: %v", err)
	}
}

func TestDatabaseContainerNameMustBeFree(t *testing.T) {
	var bad InputErrors
	m := newContainerMachine()
	m.dirs[containerRoot+"/shop-db"] = true
	if _, err := plan(t, "database-container", containerInputs("postgres:17"), m); !errors.As(err, &bad) || bad[0].Field != "name" {
		t.Fatalf("someone's folder: %v", err)
	}
	m.dirs = map[string]bool{}
	m.containers = []ContainerInfo{{Name: "x", Project: "panel-db-shop-db"}}
	if _, err := plan(t, "database-container", containerInputs("postgres:17"), m); !errors.As(err, &bad) {
		t.Fatalf("someone's Compose project: %v", err)
	}
	m.containers = nil
	m.files[containerRoot+"/shop-db/compose.yaml"] = "services: {}\n"
	if _, err := plan(t, "database-container", containerInputs("postgres:17"), m); !errors.As(err, &bad) {
		t.Fatalf("a compose.yaml the panel didn't write: %v", err)
	}
	// Its own: planning again after the job finds it done.
	m.files[containerRoot+"/shop-db/compose.yaml"] = renderCompose(ContainerChange{Name: "shop-db", Image: "mongo:8.0", Port: 27017, MemoryMiB: 512}, containerImages["mongo:8.0"])
	p, err := plan(t, "database-container", containerInputs("postgres:17"), m)
	if err != nil || p.State() != StateDone || !strings.Contains(p.Unchanged[0], "mongo:8.0") {
		t.Fatalf("already set up: %+v %v", p, err)
	}
}

func TestApplyDatabaseContainer(t *testing.T) {
	rec := &recorder{}
	a := &Applier{Exec: rec, Probe: newContainerMachine()}
	cc := ContainerChange{Name: "cache", Image: "redis:8", Port: 6380, MemoryMiB: 1024}
	undo, err := a.Apply(context.Background(), Change{Kind: StepDatabaseContainer, Container: &cc, Secret: containerPassword}, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if undo.Kind != undoContainerDown || undo.Path != "/srv/panel-databases/cache" || undo.Target != "panel-db-cache" {
		t.Fatalf("undo: %+v", undo)
	}
	env := rec.files["/srv/panel-databases/cache/.env"]
	if !strings.Contains(env, "PANEL_DB_PASSWORD="+containerPassword+"\n") || strings.Count(env, containerPassword) != 1 {
		t.Fatalf(".env: %q", env)
	}
	compose := rec.files["/srv/panel-databases/cache/compose.yaml"]
	for _, want := range []string{
		`image: "redis:8@sha256:`, `- "127.0.0.1:6380:6379"`, `- "data:/data"`, `mem_limit: "1024m"`,
		"panel.managed: database-container", `panel.database.image: "redis:8"`, `- "${PANEL_DB_PASSWORD}"`, `- "768mb"`,
	} {
		if !strings.Contains(compose, want) {
			t.Errorf("compose.yaml lacks %s:\n%s", want, compose)
		}
	}
	if strings.Contains(compose, containerPassword) {
		t.Fatal("the password is in compose.yaml")
	}
	for _, argv := range rec.argv {
		if slices.Contains(argv, containerPassword) {
			t.Fatalf("the password is on a command line: %v", argv)
		}
	}
	last := rec.argv[len(rec.argv)-1]
	if strings.Join(last, " ") != "/usr/bin/docker compose --project-name panel-db-cache --file /srv/panel-databases/cache/compose.yaml up --detach --wait" {
		t.Fatalf("started with %v", last)
	}

	// Neo4j takes "neo4j/<password>" in its own variable.
	n := ContainerChange{Name: "graph", Image: "neo4j:5", Port: 7687, MemoryMiB: 1024}
	if _, err := a.Apply(context.Background(), Change{Kind: StepDatabaseContainer, Container: &n, Secret: containerPassword}, io.Discard); err != nil {
		t.Fatal(err)
	}
	if env := rec.files["/srv/panel-databases/graph/.env"]; !strings.Contains(env, "NEO4J_AUTH=neo4j/"+containerPassword+"\n") {
		t.Fatalf("neo4j .env: %q", env)
	}

	bad := ContainerChange{Name: "../etc", Image: "redis:8", Port: 6380, MemoryMiB: 1024}
	if _, err := a.Apply(context.Background(), Change{Kind: StepDatabaseContainer, Container: &bad, Secret: containerPassword}, io.Discard); err == nil {
		t.Fatal("a journaled name outside the folder was accepted")
	}
}

func TestPostgres18KeepsItsDataInTheNewFolder(t *testing.T) {
	if got := containerImages["postgres:18"].Data; got != "/var/lib/postgresql" {
		t.Errorf("postgres 18: %s", got)
	}
	if got := containerImages["postgres:17"].Data; got != "/var/lib/postgresql/data" {
		t.Errorf("postgres 17: %s", got)
	}
}

func TestDatabaseContainerUndoKeepsTheVolume(t *testing.T) {
	m := newContainerMachine()
	m.files["/srv/panel-databases/cache/compose.yaml"] = "x"
	rec := &recorder{}
	a := &Applier{Exec: rec, Probe: m}
	if err := a.Revert(context.Background(), Undo{Kind: undoContainerDown, Path: "/srv/panel-databases/cache", Target: "panel-db-cache"}, io.Discard); err != nil {
		t.Fatal(err)
	}
	if len(rec.argv) != 1 || slices.Contains(rec.argv[0], "--volumes") || !slices.Contains(rec.argv[0], "down") {
		t.Fatalf("ran %v", rec.argv)
	}
	if err := a.Revert(context.Background(), Undo{Kind: undoContainerDown, Path: "/etc", Target: "panel-db-cache"}, io.Discard); err == nil {
		t.Fatal("a journaled path elsewhere was accepted")
	}
}

func TestDatabaseContainerRemove(t *testing.T) {
	m := newContainerMachine()
	var bad InputErrors
	if _, err := plan(t, "database-container-remove", map[string]any{"name": "cache"}, m); !errors.As(err, &bad) {
		t.Fatalf("nothing to remove: %v", err)
	}
	m.files["/srv/panel-databases/cache/compose.yaml"] = renderCompose(ContainerChange{Name: "cache", Image: "redis:8", Port: 6379, MemoryMiB: 512}, containerImages["redis:8"])
	p, err := plan(t, "database-container-remove", map[string]any{"name": "cache"}, m)
	if err != nil || p.Changes[0].Container.DeleteData || len(p.Unchanged) != 1 {
		t.Fatalf("keep the data: %+v %v", p, err)
	}
	if _, err := plan(t, "database-container-remove", map[string]any{"name": "cache", "confirm_name": "cach"}, m); !errors.As(err, &bad) || bad[0].Field != "confirm_name" {
		t.Fatalf("a mistyped name: %v", err)
	}
	p, err = plan(t, "database-container-remove", map[string]any{"name": "cache", "confirm_name": "cache"}, m)
	if err != nil || !p.Changes[0].Container.DeleteData {
		t.Fatalf("delete the data: %+v %v", p, err)
	}
	rec := &recorder{}
	a := &Applier{Exec: rec, Probe: m}
	if _, err := a.Apply(context.Background(), p.Changes[0], io.Discard); err != nil {
		t.Fatal(err)
	}
	if len(rec.argv) != 1 || !slices.Contains(rec.argv[0], "--volumes") {
		t.Fatalf("ran %v", rec.argv)
	}
}

func TestPostgresVersionChoice(t *testing.T) {
	m := newStepMachine()
	p, err := plan(t, "postgresql", nil, m)
	if err != nil || p.Changes[0].Kind != StepAptInstall || !slices.Equal(p.Changes[0].Packages, []string{"postgresql"}) {
		t.Fatalf("the distribution's by default: %+v %v", p, err)
	}
	p, err = plan(t, "postgresql", map[string]any{"version": "17"}, m)
	if err != nil {
		t.Fatal(err)
	}
	var paths []string
	for _, c := range p.Changes {
		paths = append(paths, c.Path)
		if c.Path == "/etc/apt/sources.list.d/pgdg.sources" && !strings.Contains(c.Content, "Suites: bookworm-pgdg\nComponents: main\nSigned-By: /etc/apt/keyrings/postgresql.asc\n") {
			t.Errorf("sources: %q", c.Content)
		}
	}
	if !slices.Contains(paths, "/etc/apt/keyrings/postgresql.asc") || !slices.Contains(paths, "/etc/apt/sources.list.d/pgdg.sources") {
		t.Fatalf("PGDG isn't added: %v", paths)
	}
	if c := p.Changes[2]; c.Kind != StepAptInstall || !slices.Equal(c.Packages, []string{"postgresql-17"}) {
		t.Fatalf("install: %+v", c)
	}
	if !strings.Contains(postgresKey, "BEGIN PGP PUBLIC KEY BLOCK") {
		t.Fatal("PostgreSQL's key isn't built in")
	}
	if !hasPostgres(map[string]bool{"postgresql-17": true}) || hasPostgres(map[string]bool{"postgresql-client": true}) {
		t.Fatal("hasPostgres")
	}
}

// searchContainerMachine is a container server with the kernel's default
// vm.max_map_count and 8 GB of RAM.
func searchContainerMachine() *containerMachine {
	m := newContainerMachine()
	m.mem = 8 << 30
	m.files[maxMapCountPath] = "65530\n"
	return m
}

func TestSearchContainersRaiseMaxMapCountAndSizeTheirHeap(t *testing.T) {
	for _, image := range []string{"elasticsearch:9", "opensearch:3"} {
		m := searchContainerMachine()
		p, err := plan(t, "database-container", containerInputs(image), m)
		if err != nil {
			t.Fatalf("%s: %v", image, err)
		}
		if got := kinds(p); !slices.Equal(got, []StepKind{StepFileWrite, StepSysctlSet, StepDatabaseContainer}) {
			t.Fatalf("%s: %v", image, got)
		}
		file := p.Changes[0]
		if file.Path != "/etc/sysctl.d/60-panel-db-shop-db.conf" || !strings.Contains(file.Content, "vm.max_map_count = 262144\n") ||
			!strings.HasPrefix(file.Content, "# Managed by Panel") {
			t.Errorf("%s sysctl file: %+v", image, file)
		}
		if set := p.Changes[1]; set.Settings["vm.max_map_count"] != "262144" || set.FromSettings["vm.max_map_count"] != "65530" {
			t.Errorf("%s sysctl: %+v", image, set)
		}
		cc := *p.Changes[2].Container
		compose := renderCompose(cc, containerImages[image])
		// 8 GB: the container gets 4096 MB, the heap half of that.
		if !strings.Contains(compose, `"-Xms2048m -Xmx2048m"`) || !strings.Contains(compose, `discovery.type: "single-node"`) {
			t.Errorf("%s compose.yaml:\n%s", image, compose)
		}
		// A higher value (Elastic's package sets 1048576) is kept.
		m.files[maxMapCountPath] = "1048576\n"
		p, _ = plan(t, "database-container", containerInputs(image), m)
		if got := kinds(p); !slices.Equal(got, []StepKind{StepDatabaseContainer}) {
			t.Errorf("%s with a higher max_map_count: %v", image, got)
		}
		m.mem = 2 << 30
		var blocked *BlockedError
		if _, err := plan(t, "database-container", containerInputs(image), m); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "4 GB") {
			t.Errorf("%s with 2 GB: %v", image, err)
		}
	}
	in := containerInputs("opensearch:3")
	in["password"] = "correcthorse1"
	var bad InputErrors
	if _, err := plan(t, "database-container", in, searchContainerMachine()); !errors.As(err, &bad) || bad[0].Field != "password" {
		t.Errorf("OpenSearch's password rule: %v", err)
	}
	compose := renderCompose(ContainerChange{Name: "s", Image: "elasticsearch:9", Port: 9200, MemoryMiB: 4096}, containerImages["elasticsearch:9"])
	if !strings.Contains(compose, `xpack.security.enabled: "true"`) {
		t.Errorf("Elasticsearch without logins:\n%s", compose)
	}
	env := containerEnv(containerImages["elasticsearch:9"], containerPassword)
	if !strings.Contains(env, "ELASTIC_PASSWORD="+containerPassword+"\n") {
		t.Errorf(".env: %s", env)
	}
}

func TestCassandraContainerHasNoPasswordAndSaysSo(t *testing.T) {
	m := newContainerMachine()
	p, err := plan(t, "database-container", containerInputs("cassandra:5.0"), m)
	if err != nil {
		t.Fatal(err)
	}
	c := p.Changes[0]
	if c.Secret != "" || !strings.Contains(c.Summary, "no login") || len(p.Warnings) != 1 || !strings.Contains(p.Warnings[0], "without a login") {
		t.Fatalf("plan: %+v %v", c, p.Warnings)
	}
	compose := renderCompose(*c.Container, containerImages["cassandra:5.0"])
	if !strings.Contains(compose, `MAX_HEAP_SIZE: "1024M"`) || !strings.Contains(compose, `HEAP_NEWSIZE: "256M"`) {
		t.Errorf("compose.yaml:\n%s", compose)
	}
	rec := &recorder{}
	a := &Applier{Exec: rec, Probe: m}
	if _, err := a.Apply(context.Background(), c, io.Discard); err != nil {
		t.Fatal(err)
	}
	if env := rec.files["/srv/panel-databases/shop-db/.env"]; strings.Contains(env, "=") {
		t.Errorf(".env holds a value: %q", env)
	}
	// A password where the image takes none is a broken journal entry.
	c.Secret = containerPassword
	if _, err := a.Apply(context.Background(), c, io.Discard); err == nil {
		t.Error("applied a password Cassandra can't use")
	}
}

func TestRemovingASearchContainerDeletesItsSysctlFile(t *testing.T) {
	m := newContainerMachine()
	cc := ContainerChange{Name: "shop-db", Image: "elasticsearch:9", Port: 9200, MemoryMiB: 2048}
	m.files[cc.dir()+"/"+containerComposeFile] = renderCompose(cc, containerImages["elasticsearch:9"])
	m.files[containerSysctlFile("shop-db")] = FileContent(containerRecipeID, Step{}, "vm.max_map_count = 262144")
	p, err := plan(t, "database-container-remove", map[string]any{"name": "shop-db"}, m)
	if err != nil {
		t.Fatal(err)
	}
	if got := kinds(p); !slices.Equal(got, []StepKind{StepDatabaseContainerRemove, StepFileRemove}) || p.Changes[1].Path != containerSysctlFile("shop-db") {
		t.Fatalf("remove: %v %+v", got, p.Changes)
	}
}
