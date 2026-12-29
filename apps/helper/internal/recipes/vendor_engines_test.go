package recipes

import (
	"context"
	"crypto/pbkdf2"
	"crypto/sha1" // #nosec G505 -- checking CouchDB's PBKDF2-HMAC-SHA1 format.
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

// vendorMachine is a server of a given distribution and memory, for the
// Phase 7.5 engines.
type vendorMachine struct {
	*engineMachine
	memMiB int64
}

func newVendorMachine(id, codename string, memMiB int64) *vendorMachine {
	return &vendorMachine{engineMachine: newEngineMachine(id, codename), memMiB: memMiB}
}

func (m *vendorMachine) Swap(context.Context) (SwapState, error) {
	return SwapState{Files: map[string]int64{}, FreeBytes: 100 << 30, MemBytes: m.memMiB << 20}, nil
}

// A 4 GB VPS reports about this much: the kernel keeps the rest.
const fourGBServerMiB = 3923

// vendorPassword passes every engine's rules, OpenSearch's included.
const vendorPassword = "Correct-Horse-Battery-42"

func vendorInputs() map[string]any { return map[string]any{"admin_password": vendorPassword} }

// withNow fixes the clock the key expiry is checked against.
func withNow(t *testing.T, at time.Time) {
	t.Helper()
	old := now
	now = func() time.Time { return at }
	t.Cleanup(func() { now = old })
}

// beforeNeo4jKeyExpires is a day the built-in keys are all valid.
var beforeNeo4jKeyExpires = time.Date(2026, time.December, 1, 0, 0, 0, 0, time.UTC)

// vendorRecipes: each recipe, the repository it adds, and the changes a
// fresh server gets, in order.
var vendorRecipes = map[string]struct {
	repo  string
	kinds []StepKind
}{
	"clickhouse": {"clickhouse", []StepKind{StepFileWrite, StepFileWrite, StepAptInstall, StepFileWrite, StepEngineAdmin, StepServiceEnable}},
	"elasticsearch": {"elasticsearch", []StepKind{StepFileWrite, StepFileWrite, StepFileWrite, StepAptInstall, StepFileWrite, StepEngineAdmin,
		StepServiceEnable}},
	"opensearch": {"opensearch", []StepKind{StepFileWrite, StepFileWrite, StepFileWrite, StepEngineAdmin, StepFileWrite, StepServiceEnable}},
	"couchdb":    {"couchdb", []StepKind{StepEnginePrepare, StepFileWrite, StepFileWrite, StepAptInstall, StepEngineAdmin, StepServiceEnable}},
	"influxdb":   {"influxdata", []StepKind{StepFileWrite, StepFileWrite, StepFileWrite, StepAptInstall, StepEngineAdmin, StepServiceEnable}},
	"neo4j":      {"neo4j", []StepKind{StepFileWrite, StepFileWrite, StepAptInstall, StepEngineAdmin, StepServiceEnable}},
}

func TestVendorRecipesFollowWhatEachVendorPublishes(t *testing.T) {
	withNow(t, beforeNeo4jKeyExpires)
	distros := []struct{ id, codename string }{{"debian", "bookworm"}, {"debian", "trixie"}, {"ubuntu", "jammy"}, {"ubuntu", "noble"}}
	for id, want := range vendorRecipes {
		for _, d := range distros {
			for _, arch := range []string{"amd64", "arm64"} {
				withArch(t, arch)
				p, err := plan(t, id, vendorInputs(), newVendorMachine(d.id, d.codename, 16<<10))
				if id == "neo4j" && d.codename == "bookworm" {
					var blocked *BlockedError
					if !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "Java 21") || !strings.Contains(blocked.Reason, "container") {
						t.Errorf("neo4j on Debian 12: %v", err)
					}
					continue
				}
				if err != nil {
					t.Fatalf("%s on %s %s %s: %v", id, d.id, d.codename, arch, err)
				}
				if got := kinds(p); !slices.Equal(got, want.kinds) {
					t.Fatalf("%s on %s %s: %v", id, d.id, d.codename, got)
				}
				repo := aptRepos[want.repo]
				key, sources := planned(p, repo.KeyPath), planned(p, repo.SourcesPath)
				if key == nil || !strings.HasPrefix(key.Content, "-----BEGIN PGP PUBLIC KEY BLOCK-----") {
					t.Errorf("%s: no vendor key at %s", id, repo.KeyPath)
				}
				if sources == nil || !strings.Contains(sources.Content, "URIs: "+repo.URLs[d.id]+"\n") ||
					!strings.Contains(sources.Content, "Suites: "+repo.suite(d.codename)+"\n") ||
					!strings.Contains(sources.Content, "Signed-By: "+repo.KeyPath+"\n") {
					t.Errorf("%s on %s: sources %+v", id, d.codename, sources)
				}
			}
		}
	}
}

func planned(p *Plan, path string) *Change {
	for i := range p.Changes {
		if p.Changes[i].Path == path {
			return &p.Changes[i]
		}
	}
	return nil
}

func TestVendorRepositoriesPointAtTheRightSuites(t *testing.T) {
	for repo, want := range map[string]string{
		"clickhouse": "stable", "elasticsearch": "stable", "opensearch": "stable", "influxdata": "stable", "neo4j": "stable", "couchdb": "noble",
	} {
		if got := aptRepos[repo].suite("noble"); got != want {
			t.Errorf("%s suite: %q, want %q", repo, got, want)
		}
	}
	if got := aptRepos["neo4j"].component("debian"); got != "latest" {
		t.Errorf("neo4j component: %q", got)
	}
	// The older repositories keep theirs.
	if aptRepos["pgdg"].suite("noble") != "noble-pgdg" || aptRepos["docker"].suite("noble") != "noble" {
		t.Error("pgdg or docker suite changed")
	}
}

func TestVendorRecipesRefuseWhatTheVendorDoesntPublish(t *testing.T) {
	withNow(t, beforeNeo4jKeyExpires)
	withArch(t, "amd64")
	var blocked *BlockedError
	// CouchDB builds per release: none for Ubuntu 20.04.
	if _, err := plan(t, "couchdb", vendorInputs(), newVendorMachine("ubuntu", "focal", 4<<10)); !errors.As(err, &blocked) ||
		!strings.Contains(blocked.Reason, "jammy, noble") || !strings.Contains(blocked.Reason, "Database in a container") {
		t.Errorf("CouchDB on Ubuntu 20.04: %v", err)
	}
	withArch(t, "riscv64")
	if _, err := plan(t, "clickhouse", vendorInputs(), newVendorMachine("debian", "trixie", 4<<10)); !errors.As(err, &blocked) ||
		!strings.Contains(blocked.Reason, "riscv64") {
		t.Errorf("ClickHouse on riscv64: %v", err)
	}
	withArch(t, "amd64")
	m := newVendorMachine("debian", "trixie", 4<<10)
	m.os = OSRelease{ID: "fedora", Pretty: "Fedora 43"}
	if _, err := plan(t, "influxdb", vendorInputs(), m); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "Debian and Ubuntu") {
		t.Errorf("InfluxDB on Fedora: %v", err)
	}
}

func TestNeo4jIsRefusedOnceItsBuiltInKeyExpires(t *testing.T) {
	withArch(t, "amd64")
	withNow(t, neo4jKeyExpires)
	var blocked *BlockedError
	_, err := plan(t, "neo4j", vendorInputs(), newVendorMachine("ubuntu", "noble", 4<<10))
	if !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "expired on 31 December 2026") {
		t.Fatalf("after the key expires: %v", err)
	}
	withNow(t, neo4jKeyExpires.Add(-time.Second))
	if _, err := plan(t, "neo4j", vendorInputs(), newVendorMachine("ubuntu", "noble", 4<<10)); err != nil {
		t.Fatalf("the day before: %v", err)
	}
}

func TestSearchEnginesNeedFourGigabytes(t *testing.T) {
	withNow(t, beforeNeo4jKeyExpires)
	withArch(t, "amd64")
	for _, id := range []string{"elasticsearch", "opensearch"} {
		var blocked *BlockedError
		_, err := plan(t, id, vendorInputs(), newVendorMachine("debian", "trixie", 2<<10))
		if !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "4 GB of RAM or more") || !strings.Contains(blocked.Reason, "2048 MB") {
			t.Errorf("%s with 2 GB: %v", id, err)
		}
		// A "4 GB" server, as the kernel reports it.
		if _, err := plan(t, id, vendorInputs(), newVendorMachine("debian", "trixie", fourGBServerMiB)); err != nil {
			t.Errorf("%s on a 4 GB server: %v", id, err)
		}
	}
	var blocked *BlockedError
	if _, err := plan(t, "neo4j", vendorInputs(), newVendorMachine("ubuntu", "noble", 1<<10)); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "2048 MB") {
		t.Errorf("Neo4j with 1 GB: %v", err)
	}
	if _, err := plan(t, "couchdb", vendorInputs(), newVendorMachine("ubuntu", "noble", 1<<10)); err != nil {
		t.Errorf("CouchDB with 1 GB: %v", err)
	}
}

func TestSearchHeapIsAQuarterOfTheRAM(t *testing.T) {
	withNow(t, beforeNeo4jKeyExpires)
	withArch(t, "amd64")
	for mem, want := range map[int]int{fourGBServerMiB: 960, 16 << 10: 4096, 256 << 10: searchHeapMaxMiB} {
		p, err := plan(t, "elasticsearch", vendorInputs(), newVendorMachine("ubuntu", "noble", int64(mem)))
		if err != nil {
			t.Fatal(err)
		}
		heap := planned(p, vendorEngines["elasticsearch"].HeapFile)
		w := strconv.Itoa(want)
		if heap == nil || !strings.Contains(heap.Content, "\n-Xms"+w+"m\n-Xmx"+w+"m\n") || !strings.HasPrefix(heap.Content, "# Managed by Panel") {
			t.Errorf("%d MB: %+v", mem, heap)
		}
	}
	p, _ := plan(t, "opensearch", vendorInputs(), newVendorMachine("ubuntu", "noble", 8<<10))
	if heap := planned(p, vendorEngines["opensearch"].HeapFile); heap == nil || !strings.Contains(heap.Content, "-Xmx2048m") {
		t.Errorf("OpenSearch heap: %+v", heap)
	}
}

func TestVendorRecipesKeepTheEngineOnThisServer(t *testing.T) {
	withNow(t, beforeNeo4jKeyExpires)
	withArch(t, "amd64")
	for id, want := range map[string]string{
		"clickhouse":    "<listen_host>127.0.0.1</listen_host>",
		"elasticsearch": "-E http.host=127.0.0.1 -E transport.host=127.0.0.1\n",
		"opensearch":    "-E network.host=127.0.0.1\n",
		"influxdb":      "INFLUXD_HTTP_BIND_ADDRESS=127.0.0.1:8086\n",
	} {
		p, err := plan(t, id, vendorInputs(), newVendorMachine("ubuntu", "noble", 8<<10))
		if err != nil {
			t.Fatal(err)
		}
		found := false
		for _, c := range p.Changes {
			found = found || (c.Kind == StepFileWrite && strings.Contains(c.Content, want))
		}
		if !found {
			t.Errorf("%s: no file with %q", id, want)
		}
		// Before the engine first starts, so it never listens elsewhere.
		// ClickHouse's package doesn't start it (engine.admin does), and its
		// config directory only exists once the package is in.
		startsAt := func(c Change) bool { return c.Kind == StepAptInstall || c.Kind == StepEngineAdmin }
		if id == "clickhouse" {
			startsAt = func(c Change) bool { return c.Kind == StepEngineAdmin }
		}
		if i, j := slices.IndexFunc(p.Changes, func(c Change) bool { return strings.Contains(c.Content, want) }),
			slices.IndexFunc(p.Changes, startsAt); i > j {
			t.Errorf("%s: the address is set after the engine starts", id)
		}
	}
	p, _ := plan(t, "clickhouse", vendorInputs(), newVendorMachine("ubuntu", "noble", 8<<10))
	if c := planned(p, "/etc/clickhouse-server/config.d/panel.xml"); c == nil || !strings.HasPrefix(c.Content, "<!-- Managed by Panel") {
		t.Errorf("ClickHouse's config isn't valid XML with a marker: %+v", c)
	}
}

func TestVendorPasswordsStayOutOfThePlan(t *testing.T) {
	withNow(t, beforeNeo4jKeyExpires)
	withArch(t, "amd64")
	for id := range vendorRecipes {
		m := newVendorMachine("ubuntu", "noble", 8<<10)
		first, err := plan(t, id, vendorInputs(), m)
		if err != nil {
			t.Fatal(err)
		}
		other, _ := plan(t, id, map[string]any{"admin_password": "Another-Horse-Battery-7"}, m)
		if first.Hash() != other.Hash() {
			t.Errorf("%s: the password changes the plan's hash", id)
		}
		b, _ := json.Marshal(first)
		if strings.Contains(string(b), vendorPassword) {
			t.Errorf("%s: the password is in the plan", id)
		}
		var bad InputErrors
		if _, err := plan(t, id, map[string]any{"admin_password": ""}, m); !errors.As(err, &bad) || bad[0].Field != "admin_password" {
			t.Errorf("%s without a password: %v", id, err)
		}
	}
	var bad InputErrors
	if _, err := plan(t, "opensearch", map[string]any{"admin_password": "all lower case words"}, newVendorMachine("ubuntu", "noble", 8<<10)); !errors.As(err, &bad) ||
		!strings.Contains(bad[0].Message, "symbol") {
		t.Errorf("OpenSearch's password rule: %v", err)
	}
}

func TestVendorEnginesInstalledElsewhereAreLeftAlone(t *testing.T) {
	withNow(t, beforeNeo4jKeyExpires)
	withArch(t, "amd64")
	for id := range vendorRecipes {
		e := vendorEngines[id]
		m := newVendorMachine("ubuntu", "noble", 8<<10)
		m.packages[e.Package] = true
		var blocked *BlockedError
		if _, err := plan(t, id, vendorInputs(), m); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "set up without the panel") {
			t.Errorf("%s installed by hand: %v", id, err)
		}
	}
}

func TestVendorRecipesAreDoneAfterTheirJob(t *testing.T) {
	withNow(t, beforeNeo4jKeyExpires)
	withArch(t, "amd64")
	for id := range vendorRecipes {
		m := newVendorMachine("ubuntu", "noble", 8<<10)
		first, err := plan(t, id, vendorInputs(), m)
		if err != nil {
			t.Fatal(err)
		}
		// What the job leaves behind: its files, packages and unit.
		for _, c := range first.Changes {
			switch c.Kind {
			case StepFileWrite:
				m.files[c.Path] = c.Content
			case StepAptInstall, StepEngineAdmin:
				for _, p := range c.Packages {
					m.packages[p] = true
				}
			case StepServiceEnable:
				m.enabled[c.Unit] = true
			}
		}
		m.files[engineRecord(id)] = "recorded"
		again, err := plan(t, id, map[string]any{"admin_password": ""}, m)
		if err != nil {
			t.Fatalf("%s after its job: %v", id, err)
		}
		if again.State() != StateDone {
			t.Errorf("%s after its job: %s, %v", id, again.State(), kinds(again))
		}
	}
}

// vendorExec records what applying sends, and answers engine requests.
type vendorExec struct {
	recorder
	owners map[string]string
	posts  []vendorPost
	// answers to PostJSON, by URL.
	status map[string]int
	answer map[string]string
}

type vendorPost struct{ url, user, password, body string }

func (e *vendorExec) Chown(p, owner string) error {
	if e.owners == nil {
		e.owners = map[string]string{}
	}
	e.owners[p] = owner
	return nil
}

func (e *vendorExec) RemoveFile(p string) error {
	e.argv = append(e.argv, []string{"rm", p})
	return nil
}

func (e *vendorExec) PostJSON(_ context.Context, url, user, password string, body []byte) (int, []byte, error) {
	e.posts = append(e.posts, vendorPost{url, user, password, string(body)})
	return e.status[url], []byte(e.answer[url]), nil
}

func newVendorExec() *vendorExec {
	return &vendorExec{recorder: recorder{status: 200}, status: map[string]int{}, answer: map[string]string{}}
}

func applyAdmin(t *testing.T, id string, x *vendorExec) Undo {
	t.Helper()
	a := &Applier{Exec: x, Probe: emptyMachine()}
	undo, err := a.Apply(context.Background(), Change{Kind: StepEngineAdmin, Target: id, User: vendorEngines[id].Account,
		Secret: vendorPassword, Packages: map[bool][]string{true: {"opensearch"}}[id == "opensearch"]}, io.Discard)
	if err != nil {
		t.Fatalf("%s: %v", id, err)
	}
	if _, ok := x.files[engineRecord(id)]; !ok {
		t.Errorf("%s: no record of the setup", id)
	}
	for _, argv := range x.argv {
		if strings.Contains(strings.Join(argv, " "), vendorPassword) {
			t.Errorf("%s: the password is on a command line: %v", id, argv)
		}
	}
	return undo
}

func TestClickHouseGetsItsPasswordAsAHash(t *testing.T) {
	x := newVendorExec()
	undo := applyAdmin(t, "clickhouse", x)
	e := vendorEngines["clickhouse"]
	sum := sha256.Sum256([]byte(vendorPassword))
	xml := x.files[e.AdminFile]
	if !strings.Contains(xml, "<password_sha256_hex>"+hex.EncodeToString(sum[:])+"</password_sha256_hex>") ||
		!strings.Contains(xml, `<password remove="1"/>`) || strings.Contains(xml, vendorPassword) {
		t.Errorf("users.d file: %s", xml)
	}
	if x.owners[e.AdminFile] != "clickhouse" {
		t.Errorf("owner: %v", x.owners)
	}
	if !slices.ContainsFunc(x.argv, func(a []string) bool { return slices.Equal(a, []string{systemctl, "restart", e.Unit}) }) {
		t.Errorf("ClickHouse isn't started: %v", x.argv)
	}
	if undo.Kind != undoEngineForget || undo.Path != e.AdminFile {
		t.Errorf("undo: %+v", undo)
	}
}

func TestCouchDBGetsAPBKDF2HashAndItsAnswers(t *testing.T) {
	x := newVendorExec()
	a := &Applier{Exec: x, Probe: emptyMachine()}
	if _, err := a.Apply(context.Background(), Change{Kind: StepEnginePrepare, Target: "couchdb"}, io.Discard); err != nil {
		t.Fatal(err)
	}
	answers := x.stdin[0]
	for _, want := range []string{"couchdb couchdb/mode select standalone\n", "couchdb couchdb/bindaddress string 127.0.0.1\n",
		"couchdb couchdb/cookie seen true\n", "couchdb couchdb/adminpass password \n"} {
		if !strings.Contains(answers, want) {
			t.Errorf("debconf answers lack %q:\n%s", want, answers)
		}
	}
	if !regexp.MustCompile(`couchdb couchdb/cookie string [0-9a-f]{48}\n`).MatchString(answers) {
		t.Errorf("no random cookie:\n%s", answers)
	}
	applyAdmin(t, "couchdb", x)
	e := vendorEngines["couchdb"]
	ini := x.files[e.AdminFile]
	m := regexp.MustCompile(`\nadmin = -pbkdf2-([0-9a-f]{40}),([0-9a-f]{32}),(\d+)\n`).FindStringSubmatch(ini)
	if m == nil {
		t.Fatalf("no admin hash:\n%s", ini)
	}
	iterations, _ := strconv.Atoi(m[3])
	key, _ := pbkdf2.Key(sha1.New, vendorPassword, []byte(m[2]), iterations, sha1.Size)
	if hex.EncodeToString(key) != m[1] {
		t.Error("the hash isn't CouchDB's PBKDF2 of the password")
	}
	if !strings.Contains(ini, "bind_address = 127.0.0.1") || !strings.Contains(ini, "single_node = true") || x.owners[e.AdminFile] != "couchdb" {
		t.Errorf("ini: %s, owners %v", ini, x.owners)
	}
	// The cookie is blanked in debconf once the package has used it.
	if last := x.stdin[len(x.stdin)-1]; last != "couchdb couchdb/cookie string \n" {
		t.Errorf("debconf's cookie is kept: %q", last)
	}
}

func TestElasticsearchPasswordGoesOnStdin(t *testing.T) {
	x := newVendorExec()
	applyAdmin(t, "elasticsearch", x)
	i := slices.IndexFunc(x.argv, func(a []string) bool { return a[0] == esResetPassword })
	start := slices.IndexFunc(x.argv, func(a []string) bool { return slices.Equal(a, []string{systemctl, "restart", "elasticsearch.service"}) })
	if i < 0 || start < 0 || start > i {
		t.Fatalf("start, then reset: %v", x.argv)
	}
	if x.stdin[0] != vendorPassword+"\n"+vendorPassword+"\n" {
		t.Errorf("stdin: %q", x.stdin)
	}
}

func TestOpenSearchInstallsWithThePasswordInItsEnvironment(t *testing.T) {
	x := newVendorExec()
	undo := applyAdmin(t, "opensearch", x)
	i := slices.IndexFunc(x.argv, func(a []string) bool { return a[0] == bashBin })
	if i < 0 || !strings.Contains(x.argv[i][2], "read -r OPENSEARCH_INITIAL_ADMIN_PASSWORD") || x.argv[i][len(x.argv[i])-1] != "opensearch" {
		t.Fatalf("install: %v", x.argv)
	}
	if x.stdin[0] != vendorPassword+"\n" {
		t.Errorf("stdin: %q", x.stdin)
	}
	if !slices.Equal(undo.Packages, []string{"opensearch"}) {
		t.Errorf("undo doesn't remove the package: %+v", undo)
	}
}

func TestInfluxDBIsSetUpOverItsAPI(t *testing.T) {
	x := newVendorExec()
	setup := "http://127.0.0.1:8086/api/v2/setup"
	x.status[setup] = 201
	x.answer[setup] = `{"auth":{"token":"operator-token"}}`
	var out strings.Builder
	a := &Applier{Exec: x, Probe: emptyMachine()}
	if _, err := a.Apply(context.Background(), Change{Kind: StepEngineAdmin, Target: "influxdb", User: "admin", Secret: vendorPassword}, &out); err != nil {
		t.Fatal(err)
	}
	if len(x.posts) != 1 || x.posts[0].url != setup {
		t.Fatalf("posts: %+v", x.posts)
	}
	var body map[string]string
	_ = json.Unmarshal([]byte(x.posts[0].body), &body)
	if body["username"] != "admin" || body["password"] != vendorPassword || body["org"] != influxOrg || body["bucket"] != influxBucket {
		t.Errorf("setup body: %v", body)
	}
	if strings.Contains(out.String(), "operator-token") {
		t.Error("the operator token reached the job log")
	}
	x = newVendorExec()
	x.status[setup] = 422
	x.answer[setup] = `{"code":"conflict","message":"onboarding has already been completed"}`
	a = &Applier{Exec: x, Probe: emptyMachine()}
	if _, err := a.Apply(context.Background(), Change{Kind: StepEngineAdmin, Target: "influxdb", User: "admin", Secret: vendorPassword}, io.Discard); err == nil ||
		!strings.Contains(err.Error(), "already been completed") {
		t.Errorf("a second setup: %v", err)
	}
}

func TestNeo4jChangesItsDefaultPassword(t *testing.T) {
	x := newVendorExec()
	tx := "http://127.0.0.1:7474/db/system/tx/commit"
	x.status[tx] = 200
	x.answer[tx] = `{"results":[{"columns":[],"data":[]}],"errors":[]}`
	applyAdmin(t, "neo4j", x)
	p := x.posts[0]
	if p.url != tx || p.user != "neo4j" || p.password != neo4jDefaultPassword || strings.Contains(p.body, "'") ||
		!strings.Contains(p.body, `"new":"`+vendorPassword+`"`) {
		t.Errorf("request: %+v", p)
	}
	x = newVendorExec()
	x.status[tx] = 200
	x.answer[tx] = `{"results":[],"errors":[{"code":"Neo.ClientError.General.InvalidArguments","message":"A password must be at least 8 characters."}]}`
	a := &Applier{Exec: x, Probe: emptyMachine()}
	if _, err := a.Apply(context.Background(), Change{Kind: StepEngineAdmin, Target: "neo4j", User: "neo4j", Secret: vendorPassword}, io.Discard); err == nil ||
		!strings.Contains(err.Error(), "at least 8") {
		t.Errorf("an error in a 200 answer: %v", err)
	}
	x.status[tx] = 401
	if _, err := a.Apply(context.Background(), Change{Kind: StepEngineAdmin, Target: "neo4j", User: "neo4j", Secret: vendorPassword}, io.Discard); err == nil ||
		!strings.Contains(err.Error(), "changed before") {
		t.Errorf("a changed default: %v", err)
	}
}

func TestUndoingAVendorEngineKeepsItsData(t *testing.T) {
	x := newVendorExec()
	a := &Applier{Exec: x, Probe: emptyMachine()}
	e := vendorEngines["clickhouse"]
	if err := a.Revert(context.Background(), Undo{Kind: undoEngineForget, Target: "clickhouse", Path: e.AdminFile}, io.Discard); err != nil {
		t.Fatal(err)
	}
	want := [][]string{{"rm", engineRecord("clickhouse")}, {"rm", e.AdminFile}}
	if !slices.EqualFunc(x.argv, want, slices.Equal) {
		t.Errorf("removed %v", x.argv)
	}
	for _, argv := range x.argv {
		if strings.Contains(strings.Join(argv, " "), e.Data) {
			t.Errorf("undo touches the data: %v", argv)
		}
	}
	// A journal entry naming another file is refused.
	if err := a.Revert(context.Background(), Undo{Kind: undoEngineForget, Target: "clickhouse", Path: "/etc/passwd"}, io.Discard); err == nil {
		t.Error("removed a file that isn't ClickHouse's login file")
	}
}
