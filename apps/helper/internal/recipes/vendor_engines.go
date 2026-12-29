package recipes

import (
	"context"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha1" // #nosec G505 -- CouchDB's -pbkdf2- admin hash format is PBKDF2-HMAC-SHA1, read by every CouchDB 3.
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"strings"
	"time"
)

// Database engines from their vendors' apt repositories (TODO.md Phase
// 7.5, PLAN.md 5.9.6): ClickHouse, Elasticsearch, OpenSearch, CouchDB,
// InfluxDB 2 and Neo4j. Each recipe adds the vendor's repository (key
// built in, aptrepo.go), keeps the engine on 127.0.0.1, and turns logins
// on with the admin password the person sets, which the panel doesn't
// keep. Like the other database steps, that password never goes on a
// command line (other accounts can read those in /proc): it is hashed by
// the helper, or sent on stdin or in a request body to 127.0.0.1.
const (
	// StepEnginePrepare checks the server can run the engine (memory, an
	// install made without the panel) and, for CouchDB, answers its
	// package's setup questions before apt.install asks them.
	StepEnginePrepare StepKind = "engine.prepare"
	// StepEngineAdmin sets the engine's admin password and starts it.
	// For OpenSearch it is also the install: its package refuses to
	// install without the password in its environment.
	StepEngineAdmin StepKind = "engine.admin"

	// undoEngineForget removes the panel's record of the engine and the
	// login file the admin step wrote, keeping the data.
	undoEngineForget = "engine.forget"
)

// engineRecords holds one file per engine the panel set up. The engines
// keep their admin login in their own data, which the planner can't read,
// so the record is how a second plan knows the job ran (and that an
// install it finds without a record was made by someone else).
const engineRecords = "/var/lib/panel/engines"

func engineRecord(id string) string { return engineRecords + "/" + id }

// Memory floors. A "4 GB" server reports about 3.8 GiB (the kernel keeps
// the rest), so the search engines' floor sits below 4096 MiB.
const (
	searchMinMemoryMiB = 3584
	javaMinMemoryMiB   = 2048
	smallMinMemoryMiB  = 1024
	// searchHeapShare: the search engines' Java heap is 1/searchHeapShare
	// of the RAM. Their own default is half, for a server that runs
	// nothing else; a panel server runs apps too, and the operating
	// system's file cache needs the rest for the indexes.
	searchHeapShare = 4
	// searchHeapMaxMiB stays under 32 GB, where Java stops compressing
	// object pointers and a bigger heap holds less.
	searchHeapMaxMiB = 31 * 1024
	heapRoundMiB     = 64
)

// Waiting for an engine to answer after it starts: Java engines take a
// minute on a small server the first time.
const (
	engineStartTries = 90
	engineStartPause = 2 * time.Second
	// couchdbHashIterations: PBKDF2 rounds for CouchDB's admin hash, the
	// order of magnitude OWASP gives for PBKDF2-HMAC-SHA1. CouchDB
	// checks a login once, then caches it.
	couchdbHashIterations = 100_000
	couchdbSaltBytes      = 16
	couchdbCookieBytes    = 24
	// enginePostLimit bounds what a setup request's answer may be.
	enginePostLimit = 64 << 10
)

// Commands of these steps, by absolute path.
const (
	debconfSetSelections = "/usr/bin/debconf-set-selections"
	esResetPassword      = "/usr/share/elasticsearch/bin/elasticsearch-reset-password" // #nosec G101 -- a command path, not a credential
)

// vendorEngine is one engine these recipes install.
type vendorEngine struct {
	Title string
	// Package is the server package; installed without a record means
	// someone else set it up.
	Package      string
	Unit         string
	MinMemoryMiB int
	// Account is the admin account the password is for.
	Account string
	// Data is where the engine keeps its databases (kept on undo).
	Data string
	// AdminFile is the engine's own config file the admin login is
	// written to (hashed), "" when the engine keeps it in its data.
	AdminFile string
	// HeapFile sets a Java engine's heap; "" lets the engine choose.
	HeapFile string
	// Ready is a URL on 127.0.0.1 that answers 200 once it serves; ""
	// when systemd's start already waits for that (Type=notify).
	Ready string
}

var vendorEngines = map[string]vendorEngine{
	"clickhouse": {
		Title: "ClickHouse", Package: "clickhouse-server", Unit: "clickhouse-server.service", MinMemoryMiB: smallMinMemoryMiB,
		Account: "default", Data: "/var/lib/clickhouse", AdminFile: "/etc/clickhouse-server/users.d/panel-admin.xml",
		Ready: "http://127.0.0.1:8123/ping",
	},
	"elasticsearch": {
		Title: "Elasticsearch", Package: "elasticsearch", Unit: "elasticsearch.service", MinMemoryMiB: searchMinMemoryMiB,
		Account: "elastic", Data: "/var/lib/elasticsearch", HeapFile: "/etc/elasticsearch/jvm.options.d/panel.options",
	},
	"opensearch": {
		Title: "OpenSearch", Package: "opensearch", Unit: "opensearch.service", MinMemoryMiB: searchMinMemoryMiB,
		Account: "admin", Data: "/var/lib/opensearch", HeapFile: "/etc/opensearch/jvm.options.d/panel.options",
	},
	"couchdb": {
		Title: "CouchDB", Package: "couchdb", Unit: "couchdb.service", MinMemoryMiB: smallMinMemoryMiB,
		Account: "admin", Data: "/var/lib/couchdb", AdminFile: "/opt/couchdb/etc/default.d/panel.ini",
		Ready: "http://127.0.0.1:5984/_up",
	},
	"influxdb": {
		Title: "InfluxDB 2", Package: "influxdb2", Unit: "influxdb.service", MinMemoryMiB: smallMinMemoryMiB,
		Account: "admin", Data: "/var/lib/influxdb", Ready: "http://127.0.0.1:8086/health",
	},
	"neo4j": {
		Title: "Neo4j", Package: "neo4j", Unit: "neo4j.service", MinMemoryMiB: javaMinMemoryMiB,
		Account: "neo4j", Data: "/var/lib/neo4j", Ready: "http://127.0.0.1:7474/",
	},
}

// InfluxDB's first organisation and bucket, the names the container
// route uses too.
const (
	influxOrg    = "panel"
	influxBucket = "default"
)

func init() {
	maps.Copy(allowedFields, map[StepKind][]string{
		StepEnginePrepare: {"target"},
		StepEngineAdmin:   {"target", "password"},
	})
}

func isVendorEngineStep(k StepKind) bool { return k == StepEnginePrepare || k == StepEngineAdmin }

func validateVendorEngine(s Step, inputs map[string]*Input) error {
	if _, ok := vendorEngines[s.Target]; !ok {
		return fmt.Errorf("target %q isn't an engine the helper knows", s.Target)
	}
	if s.Kind == StepEngineAdmin {
		return requireRef("password", s.Password, inputs, InputPassword)
	}
	return nil
}

func (pl *planner) stepVendorEngine(s Step) (bool, error) {
	switch s.Kind {
	case StepEnginePrepare:
		return true, pl.enginePrepare(s)
	case StepEngineAdmin:
		return true, pl.engineAdmin(s)
	}
	return false, nil
}

func (pl *planner) memoryMiB() (int, error) {
	swap, err := pl.probe.Swap(pl.ctx)
	if err != nil {
		return 0, err
	}
	return int(swap.MemBytes >> 20), nil
}

func (pl *planner) engineRecorded(id string) (bool, error) {
	_, _, exists, err := pl.probe.ReadFile(pl.ctx, engineRecord(id))
	return exists, err
}

func memoryReason(title string, need, have int) string {
	if need >= searchMinMemoryMiB {
		return fmt.Sprintf("%s needs a server with 4 GB of RAM or more: it keeps a large share of its indexes in memory, and on less it "+
			"crowds out your apps or is stopped by the kernel. This server has %d MB. A container needs the same memory, "+
			"so this takes a bigger server.", title, have)
	}
	return fmt.Sprintf("%s needs a server with at least %d MB of RAM; this one has %d MB.", title, need, have)
}

func (pl *planner) enginePrepare(s Step) error {
	e := vendorEngines[s.Target]
	have, err := pl.memoryMiB()
	if err != nil {
		return err
	}
	if have < e.MinMemoryMiB {
		return &BlockedError{Reason: memoryReason(e.Title, e.MinMemoryMiB, have)}
	}
	recorded, err := pl.engineRecorded(s.Target)
	if err != nil {
		return err
	}
	installed, err := pl.packages()
	if err != nil {
		return err
	}
	if installed[e.Package] && !recorded {
		return &BlockedError{Reason: fmt.Sprintf("%s is already installed here, set up without the panel. "+
			"The panel leaves an existing %s's accounts and settings as they are.", e.Title, e.Title)}
	}
	if s.Target == "couchdb" && !recorded {
		pl.change(Change{Kind: StepEnginePrepare, Target: s.Target,
			Summary: "Answer the CouchDB package's setup questions before it asks them: a single server (standalone), " +
				"listening on 127.0.0.1, a new random Erlang cookie, and no admin password there (the panel writes the login itself, hashed)"})
	}
	return nil
}

// checkSearchPassword is OpenSearch's rule for its admin password: its
// installer refuses one without upper and lower case, a digit and a
// symbol (and one its strength meter calls weak, which the form's
// generator never makes).
func checkSearchPassword(field, password string) error {
	for _, set := range []string{"abcdefghijklmnopqrstuvwxyz", "ABCDEFGHIJKLMNOPQRSTUVWXYZ", "0123456789"} {
		if !strings.ContainsAny(password, set) {
			return InputErrors{{Field: field, Message: "OpenSearch needs upper and lower case letters, a digit and a symbol: use the generator"}}
		}
	}
	if !strings.ContainsFunc(password, func(r rune) bool {
		return !strings.ContainsRune("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", r)
	}) {
		return InputErrors{{Field: field, Message: "OpenSearch needs upper and lower case letters, a digit and a symbol: use the generator"}}
	}
	return nil
}

func (pl *planner) engineAdmin(s Step) error {
	e := vendorEngines[s.Target]
	recorded, err := pl.engineRecorded(s.Target)
	if err != nil {
		return err
	}
	if recorded {
		pl.unchanged(fmt.Sprintf("%s asks for a login; its admin account %s was set when the panel installed it", e.Title, e.Account))
		return nil
	}
	field := refName(s.Password)
	password := pl.values[field].(string)
	if password == "" {
		return InputErrors{{Field: field, Message: "Enter a password for " + e.Title + "'s " + e.Account + " account"}}
	}
	if err := checkASCIIPassword(field, password); err != nil {
		return err
	}
	if s.Target == "opensearch" {
		if err := checkSearchPassword(field, password); err != nil {
			return err
		}
	}
	// Elasticsearch's package ships its jvm.options.d; OpenSearch's comes
	// with the install this step does, so its heap file follows it.
	if s.Target == "elasticsearch" {
		if err := pl.planHeap(e); err != nil {
			return err
		}
	}
	c := Change{Kind: StepEngineAdmin, Target: s.Target, User: e.Account, Secret: password, Summary: adminSummary(s.Target, e)}
	if s.Target == "opensearch" {
		c.Packages = []string{e.Package}
	}
	pl.change(c)
	if s.Target == "opensearch" {
		return pl.planHeap(e)
	}
	return nil
}

// adminSummary says what the admin step does, per engine.
func adminSummary(id string, e vendorEngine) string {
	switch id {
	case "clickhouse":
		return "Give ClickHouse's default account the password you entered (stored as its SHA-256 in " + e.AdminFile +
			", readable by ClickHouse only) and the right to manage accounts, then start ClickHouse"
	case "elasticsearch":
		return "Start Elasticsearch (it turns on logins and TLS itself the first time), then set the elastic account's password " +
			"to the one you entered, sent to elasticsearch-reset-password on its input"
	case "opensearch":
		return "Install OpenSearch with the password you entered for its admin account (OpenSearch's installer hashes it " +
			"and turns on its security plugin, with logins and TLS)"
	case "couchdb":
		return "Write the admin account admin into " + e.AdminFile + " (the password you entered, hashed with PBKDF2; readable by " +
			"CouchDB only), with 127.0.0.1 and a single node, then restart CouchDB"
	case "influxdb":
		return fmt.Sprintf("Start InfluxDB and run its first setup on 127.0.0.1: the account admin with the password you entered, "+
			"the organisation %s and the bucket %s", influxOrg, influxBucket)
	case "neo4j":
		return "Start Neo4j and change the neo4j account's password from Neo4j's default to the one you entered"
	}
	return "Set " + e.Title + "'s admin password"
}

// searchHeapMiB is the heap for a search engine on a server with mem MiB.
func searchHeapMiB(mem int) int {
	heap := mem / searchHeapShare / heapRoundMiB * heapRoundMiB
	return min(max(heap, heapRoundMiB), searchHeapMaxMiB)
}

func (pl *planner) planHeap(e vendorEngine) error {
	mem, err := pl.memoryMiB()
	if err != nil {
		return err
	}
	heap := searchHeapMiB(mem)
	body := fmt.Sprintf("# %d MB, a quarter of this server's %d MB of RAM: the apps next to %s keep the rest,\n"+
		"# and the system's file cache uses it for the indexes. Both numbers alike, so the heap never resizes.\n-Xms%dm\n-Xmx%dm\n",
		heap, mem, e.Title, heap, heap)
	return planFileContent(pl, Step{Kind: StepFileWrite, Path: e.HeapFile, Mode: "0644"}, body)
}

// ─── Applying ────────────────────────────────────────────────────────

// enginePoster is the part of the real executor that sends a JSON request
// to an engine on 127.0.0.1 (InfluxDB's setup, Neo4j's password change).
// It is a separate interface so the other fakes don't need it.
type enginePoster interface {
	PostJSON(ctx context.Context, url, user, password string, body []byte) (int, []byte, error)
}

func (a *Applier) applyVendorEngine(ctx context.Context, c Change, out io.Writer) (Undo, bool, error) {
	switch c.Kind {
	case StepEnginePrepare:
		if c.Target != "couchdb" {
			return Undo{}, true, fmt.Errorf("nothing to prepare for %q", c.Target)
		}
		undo := Undo{Kind: undoNone, Summary: "The answers stay in debconf until CouchDB's package is purged; they only matter when it is installed"}
		cookie, err := randomHex(couchdbCookieBytes)
		if err != nil {
			return undo, true, err
		}
		return undo, true, a.Exec.RunInput(ctx, []string{debconfSetSelections}, []byte(couchdbSelections(cookie)), out)
	case StepEngineAdmin:
		e, ok := vendorEngines[c.Target]
		if !ok {
			return Undo{}, true, fmt.Errorf("unknown engine %q", c.Target)
		}
		summary := "Forget that the panel set " + e.Title + " up"
		if e.AdminFile != "" {
			summary += " and delete " + e.AdminFile
		}
		undo := Undo{Kind: undoEngineForget, Target: c.Target, Path: e.AdminFile,
			Summary: summary + "; its data in " + e.Data + " stays (removing the packages keeps it too)"}
		if c.Target == "opensearch" {
			undo.Packages = c.Packages
		}
		if err := a.engineAdmin(ctx, c, e, out); err != nil {
			return undo, true, err
		}
		return undo, true, a.recordEngine(c.Target, e)
	}
	return Undo{}, false, nil
}

func (a *Applier) revertVendorEngine(ctx context.Context, u Undo, out io.Writer) (bool, error) {
	if u.Kind != undoEngineForget {
		return false, nil
	}
	e, ok := vendorEngines[u.Target]
	if !ok || u.Path != e.AdminFile {
		return true, fmt.Errorf("refusing to remove %q", u.Path)
	}
	if err := a.Exec.RemoveFile(engineRecord(u.Target)); err != nil {
		return true, err
	}
	if u.Path != "" {
		if err := a.Exec.RemoveFile(u.Path); err != nil {
			return true, err
		}
	}
	if len(u.Packages) > 0 {
		return true, a.Revert(ctx, Undo{Kind: undoAptRemove, Packages: u.Packages}, out)
	}
	return true, nil
}

func (a *Applier) recordEngine(id string, e vendorEngine) error {
	if err := a.Exec.MakeDir(engineRecords, 0o700, ""); err != nil {
		return err
	}
	body := managedMarker("#", id) + fmt.Sprintf("# The panel installed %s and set its admin account (%s) on %s.\n",
		e.Title, e.Account, time.Now().UTC().Format(time.DateOnly))
	return a.Exec.WriteFile(engineRecord(id), []byte(body), 0o600)
}

func (a *Applier) engineAdmin(ctx context.Context, c Change, e vendorEngine, out io.Writer) error {
	if c.Secret == "" {
		return errors.New("no admin password")
	}
	switch c.Target {
	case "clickhouse":
		sum := sha256.Sum256([]byte(c.Secret))
		if err := a.writeOwned(e.AdminFile, clickhouseAdminXML(hex.EncodeToString(sum[:])), 0o600, "clickhouse"); err != nil {
			return err
		}
		return a.startEngine(ctx, e, out)
	case "elasticsearch":
		if err := a.startEngine(ctx, e, out); err != nil {
			return err
		}
		// -i reads the new password twice from stdin, -b skips "are you
		// sure"; the tool finds the node's TLS settings itself.
		argv := []string{esResetPassword, "-u", e.Account, "-i", "-b", "--url", "https://127.0.0.1:9200"}
		return a.runScrubbed(ctx, argv, c.Secret+"\n"+c.Secret+"\n", []string{c.Secret}, out)
	case "opensearch":
		return a.installOpenSearch(ctx, c, out)
	case "couchdb":
		ini, err := couchdbAdminINI(c.Secret)
		if err != nil {
			return err
		}
		if err := a.writeOwned(e.AdminFile, ini, 0o640, "couchdb"); err != nil {
			return err
		}
		// The cookie is in CouchDB's vm.args now; debconf's copy sits in
		// a world-readable file, so it is blanked (an upgrade reads it
		// back from vm.args).
		if err := a.Exec.RunInput(ctx, []string{debconfSetSelections}, []byte("couchdb couchdb/cookie string \n"), out); err != nil {
			return err
		}
		return a.startEngine(ctx, e, out)
	case "influxdb":
		if err := a.startEngine(ctx, e, out); err != nil {
			return err
		}
		return a.influxSetup(ctx, c, out)
	case "neo4j":
		if err := a.startEngine(ctx, e, out); err != nil {
			return err
		}
		return a.neo4jPassword(ctx, c, out)
	}
	return fmt.Errorf("unknown engine %q", c.Target)
}

// writeOwned writes a file only the engine's account may read.
func (a *Applier) writeOwned(path, content string, mode fs.FileMode, owner string) error {
	if err := a.Exec.WriteFile(path, []byte(content), mode); err != nil {
		return err
	}
	return a.Exec.Chown(path, owner)
}

// startEngine (re)starts the engine with the settings written so far, then
// waits until it answers. restart, not start: CouchDB is already running
// (and stopping, without an admin) after its install, Neo4j too.
func (a *Applier) startEngine(ctx context.Context, e vendorEngine, out io.Writer) error {
	// Drop-ins written before the package's unit existed are read now.
	if err := a.Exec.Run(ctx, []string{systemctl, "daemon-reload"}, out); err != nil {
		return err
	}
	if err := a.Exec.Run(ctx, []string{systemctl, "restart", e.Unit}, out); err != nil {
		return err
	}
	if e.Ready == "" {
		return nil
	}
	for i := 0; ; i++ {
		if status, err := a.Exec.HTTPStatus(ctx, e.Ready, "", false); err == nil && status == 200 {
			return nil
		}
		if i == engineStartTries {
			return fmt.Errorf("%s didn't start answering on %s; see journalctl -u %s", e.Title, e.Ready, e.Unit)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(engineStartPause):
		}
		_, _ = fmt.Fprintf(out, "Waiting for %s to start…\n", e.Title)
	}
}

// installOpenSearch installs the package with the admin password in
// OPENSEARCH_INITIAL_ADMIN_PASSWORD, which its installer requires: read
// from stdin by the shell, so it is in the environment of apt and the
// package's scripts (readable by root only) and never on a command line.
func (a *Applier) installOpenSearch(ctx context.Context, c Change, out io.Writer) error {
	if len(c.Packages) == 0 {
		return errors.New("nothing to install")
	}
	if err := a.updateLists(ctx, out); err != nil {
		return err
	}
	script := `IFS= read -r OPENSEARCH_INITIAL_ADMIN_PASSWORD && export OPENSEARCH_INITIAL_ADMIN_PASSWORD && exec "$@" </dev/null`
	argv := append([]string{bashBin, "-c", script, "opensearch-install"}, aptArgs("install", c.Packages...)...)
	return a.runScrubbed(ctx, argv, c.Secret+"\n", []string{c.Secret}, out)
}

func (a *Applier) poster() (enginePoster, error) {
	p, ok := a.Exec.(enginePoster)
	if !ok {
		return nil, errors.New("this executor can't send requests to an engine")
	}
	return p, nil
}

// influxSetup is InfluxDB's first-run setup over its API. The answer holds
// the operator's all-access token, which is dropped: the person logs in
// with the account, and makes tokens for apps in InfluxDB's own screens.
func (a *Applier) influxSetup(ctx context.Context, c Change, out io.Writer) error {
	post, err := a.poster()
	if err != nil {
		return err
	}
	body, _ := json.Marshal(map[string]string{"username": c.User, "password": c.Secret, "org": influxOrg, "bucket": influxBucket})
	status, answer, err := post.PostJSON(ctx, "http://127.0.0.1:8086/api/v2/setup", "", "", body)
	if err != nil {
		return err
	}
	if status != 201 {
		return fmt.Errorf("InfluxDB refused its first setup (HTTP %d): %s", status, scrub(jsonMessage(answer), []string{c.Secret}))
	}
	_, _ = fmt.Fprintf(out, "Set InfluxDB up: account %s, organisation %s, bucket %s\n", c.User, influxOrg, influxBucket)
	return nil
}

// neo4jDefaultPassword is the password every new Neo4j starts with, and
// must change before anything else.
const neo4jDefaultPassword = "neo4j" // #nosec G101 -- Neo4j's published default, replaced right here.

// neo4jPassword replaces the default password through Neo4j's HTTP API.
// The passwords are query parameters, so no value is spliced into Cypher.
func (a *Applier) neo4jPassword(ctx context.Context, c Change, out io.Writer) error {
	post, err := a.poster()
	if err != nil {
		return err
	}
	body, _ := json.Marshal(map[string]any{"statements": []any{map[string]any{
		"statement":  "ALTER CURRENT USER SET PASSWORD FROM $old TO $new",
		"parameters": map[string]string{"old": neo4jDefaultPassword, "new": c.Secret},
	}}})
	status, answer, err := post.PostJSON(ctx, "http://127.0.0.1:7474/db/system/tx/commit", c.User, neo4jDefaultPassword, body)
	if err != nil {
		return err
	}
	if status == 401 {
		return errors.New("Neo4j refused its default login: its password was changed before; the panel leaves it as it is")
	}
	var result struct {
		Errors []struct{ Code, Message string } `json:"errors"`
	}
	if status != 200 || json.Unmarshal(answer, &result) != nil {
		return fmt.Errorf("Neo4j answered HTTP %d", status)
	}
	if len(result.Errors) > 0 {
		return fmt.Errorf("Neo4j refused the new password: %s", scrub(result.Errors[0].Message, []string{c.Secret}))
	}
	_, _ = fmt.Fprintln(out, "Changed the neo4j account's password")
	return nil
}

// jsonMessage is the "message" of an error answer, cut to one line.
func jsonMessage(b []byte) string {
	var m struct{ Message string }
	if json.Unmarshal(b, &m) != nil || m.Message == "" {
		return "no reason given"
	}
	return truncate(strings.ReplaceAll(m.Message, "\n", " "), maxReasonLength)
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + "…"
}

func randomHex(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

// couchdbSelections answers the CouchDB package's questions. Without a
// cookie its setup asks forever, and nobody can answer here.
func couchdbSelections(cookie string) string {
	var b strings.Builder
	for _, q := range [][3]string{
		{"mode", "select", "standalone"},
		{"bindaddress", "string", "127.0.0.1"},
		{"cookie", "string", cookie},
		// Empty: the package would write the password in plain text, and
		// the panel writes its hash instead (couchdbAdminINI).
		{"adminpass", "password", ""},
		{"adminpass_again", "password", ""},
	} {
		fmt.Fprintf(&b, "couchdb couchdb/%s %s %s\ncouchdb couchdb/%s seen true\n", q[0], q[1], q[2], q[0])
	}
	return b.String()
}

// couchdbAdminINI is the panel's CouchDB settings: the admin login as
// CouchDB's own -pbkdf2- hash (derived key, salt, rounds), so CouchDB never
// sees nor rewrites a plain password, plus the address and single-node
// mode. In default.d, not local.d: CouchDB saves changes made in its own
// screens to the last local file, which must not be this one.
func couchdbAdminINI(password string) (string, error) {
	salt, err := randomHex(couchdbSaltBytes)
	if err != nil {
		return "", err
	}
	key, err := pbkdf2.Key(sha1.New, password, []byte(salt), couchdbHashIterations, sha1.Size)
	if err != nil {
		return "", err
	}
	var b strings.Builder
	b.WriteString(managedMarker(";", "couchdb"))
	b.WriteString("; The admin login (hashed), and CouchDB kept on this server as a single node.\n")
	fmt.Fprintf(&b, "[admins]\nadmin = -pbkdf2-%s,%s,%d\n\n", hex.EncodeToString(key), salt, couchdbHashIterations)
	b.WriteString("[chttpd]\nbind_address = 127.0.0.1\n\n")
	// single_node makes CouchDB create its system databases (_users,
	// _replicator) itself.
	b.WriteString("[couchdb]\nsingle_node = true\n")
	return b.String(), nil
}

// clickhouseAdminXML gives the default account a password (its SHA-256,
// the form ClickHouse's own installer writes) in place of the empty one,
// and lets it manage accounts so apps can get their own with SQL.
func clickhouseAdminXML(sha256Hex string) string {
	return `<!-- Managed by Panel (recipe "clickhouse"). Edits here may be replaced. -->
<!-- The default account's password, as its SHA-256. -->
<clickhouse>
  <users>
    <default>
      <password remove="1"/>
      <password_sha256_hex>` + sha256Hex + `</password_sha256_hex>
      <access_management>1</access_management>
    </default>
  </users>
</clickhouse>
`
}
