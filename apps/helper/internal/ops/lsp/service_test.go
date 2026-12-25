package lsp

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"sync"
	"testing"
	"time"

	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

const testDir = "/var/www/shop"

var (
	alice = rpc.Caller{User: "alice", Role: protocol.RoleAdmin}
	bob   = rpc.Caller{User: "bob", Role: protocol.RoleAdmin}
)

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *clock) add(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

// fakeServer answers requests with {"echo": method} and, for didOpen, sends
// one publishDiagnostics, like a language server would.
type fakeServer struct {
	spec    Spec
	stopped chan struct{}
	once    sync.Once
	toSrv   *io.PipeWriter
	fromSrv *io.PipeWriter
	got     chan string
}

type fixture struct {
	svc      *Service
	clock    *clock
	mu       sync.Mutex
	launched []*fakeServer
	folder   Folder
	missing  map[string]bool
	nextID   int
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	f := &fixture{
		clock:   &clock{t: time.Date(2026, 12, 25, 10, 0, 0, 0, time.UTC)},
		folder:  Folder{Owner: "shop", UID: 1001, GID: 1001, Home: "/home/shop", NodeModules: true, TypeScript: true, ESLint: true},
		missing: map[string]bool{},
	}
	f.svc = &Service{
		InstallDir: "/opt/panel/current",
		Inspect: func(_ context.Context, dir string) (Folder, error) {
			if dir != testDir {
				return Folder{}, rpc.Errorf(protocol.RpcErrorCodeForbidden, "not an app folder")
			}
			return f.folder, nil
		},
		Launch: f.launch,
		Exists: func(p string) bool { return !f.missing[p] },
		Now:    f.clock.now,
		NewID: func() string {
			f.mu.Lock()
			defer f.mu.Unlock()
			f.nextID++
			return fmt.Sprintf("%032x", f.nextID)
		},
	}
	t.Cleanup(func() { f.svc.stopAll("test over") })
	return f
}

func (f *fixture) launch(spec Spec) (*Process, error) {
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	srv := &fakeServer{spec: spec, stopped: make(chan struct{}), toSrv: inW, fromSrv: outW, got: make(chan string, 100)}
	f.mu.Lock()
	f.launched = append(f.launched, srv)
	f.mu.Unlock()
	go srv.serve(inR, outW)
	stop := func() {
		srv.once.Do(func() {
			close(srv.stopped)
			_ = inW.Close()
			_ = outW.Close()
		})
	}
	return &Process{In: inW, Out: outR, Wait: func() error { <-srv.stopped; return nil }, Stop: stop}, nil
}

func (s *fakeServer) serve(in io.Reader, out io.Writer) {
	r := bufio.NewReader(in)
	for {
		body, err := readFrame(r)
		if err != nil {
			return
		}
		s.got <- string(body)
		var msg struct {
			ID     any    `json:"id"`
			Method string `json:"method"`
			Params struct {
				TextDocument struct {
					URI string `json:"uri"`
				} `json:"textDocument"`
			} `json:"params"`
		}
		_ = json.Unmarshal(body, &msg)
		var reply []byte
		switch {
		case msg.ID != nil && msg.Method != "":
			reply, _ = json.Marshal(map[string]any{"jsonrpc": "2.0", "id": msg.ID, "result": map[string]any{"echo": msg.Method}})
		case msg.Method == "textDocument/didOpen":
			reply, _ = json.Marshal(map[string]any{"jsonrpc": "2.0", "method": "textDocument/publishDiagnostics",
				"params": map[string]any{"uri": msg.Params.TextDocument.URI, "diagnostics": []any{}}})
		default:
			continue
		}
		if err := writeFrame(out, reply); err != nil {
			return
		}
	}
}

func (f *fixture) last() *fakeServer {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.launched[len(f.launched)-1]
}

func (f *fixture) start(t *testing.T, c rpc.Caller, server protocol.LspServer) protocol.LspStartResult {
	t.Helper()
	out, err := f.svc.Start(context.Background(), c, protocol.LspStartParams{Dir: testDir, Server: server})
	if err != nil {
		t.Fatalf("start: %v", err)
	}
	return out
}

func mustRunning(t *testing.T, out protocol.LspStartResult) string {
	t.Helper()
	if !out.Running || out.ID == nil {
		reason := ""
		if out.Reason != nil {
			reason = *out.Reason
		}
		t.Fatalf("not running: %s", reason)
	}
	return *out.ID
}

func reasonOf(r *string) string {
	if r == nil {
		return ""
	}
	return *r
}

func TestStartRunsAsTheFolderOwnerWithAMemoryCap(t *testing.T) {
	f := newFixture(t)
	id := mustRunning(t, f.start(t, alice, protocol.LspServerTypescript))
	spec := f.last().spec
	if spec.UID != 1001 || spec.GID != 1001 || spec.User != "shop" || spec.Home != "/home/shop" {
		t.Fatalf("not run as the owner: %+v", spec)
	}
	if spec.Dir != testDir || spec.MemoryMax != "1536M" || spec.Unit != "panel-lsp-"+id[:12] {
		t.Fatalf("spec = %+v", spec)
	}
	want := []string{"/opt/panel/current/runtime/node/bin/node", "/opt/panel/current/api/packages/language-servers/node_modules/typescript-language-server/lib/cli.mjs", "--stdio"}
	if strings.Join(spec.Argv, " ") != strings.Join(want, " ") {
		t.Fatalf("argv = %v", spec.Argv)
	}

	args := strings.Join(systemdRunArgs(spec), " ")
	for _, part := range []string{"--uid=1001", "--gid=1001", "--property=MemoryMax=1536M", "--working-directory=" + testDir, "--pipe", "--setenv=HOME=/home/shop", "-- /opt/panel/current/runtime/node/bin/node"} {
		if !strings.Contains(args, part) {
			t.Errorf("systemd-run args lack %q: %s", part, args)
		}
	}
}

func TestStartIsOffWithAReasonInsteadOfRunning(t *testing.T) {
	cases := []struct {
		name   string
		change func(*fixture)
		server protocol.LspServer
		want   string
	}{
		{"root-owned", func(f *fixture) { f.folder.UID = 0 }, protocol.LspServerTypescript, "belongs to root"},
		{"no node_modules", func(f *fixture) { f.folder.NodeModules = false }, protocol.LspServerTypescript, "no node_modules"},
		{"no typescript", func(f *fixture) { f.folder.TypeScript = false }, protocol.LspServerTypescript, "no typescript"},
		{"no eslint", func(f *fixture) { f.folder.ESLint = false }, protocol.LspServerEslint, "no eslint"},
		{"not in this build", func(f *fixture) {
			f.missing["/opt/panel/current/api/packages/language-servers/eslint-server.cjs"] = true
		}, protocol.LspServerEslint, "doesn't include the language servers"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := newFixture(t)
			tc.change(f)
			out := f.start(t, alice, tc.server)
			if out.Running || !strings.Contains(reasonOf(out.Reason), tc.want) {
				t.Fatalf("got running=%v reason=%q, want off with %q", out.Running, reasonOf(out.Reason), tc.want)
			}
			if len(f.launched) != 0 {
				t.Fatal("launched anyway")
			}
		})
	}
}

func TestStartRefusesAFolderThePanelDoesntShow(t *testing.T) {
	f := newFixture(t)
	_, err := f.svc.Start(context.Background(), alice, protocol.LspStartParams{Dir: "/etc", Server: protocol.LspServerTypescript})
	var rerr *rpc.Error
	if !errors.As(err, &rerr) || rerr.Code != protocol.RpcErrorCodeForbidden {
		t.Fatalf("err = %v, want forbidden", err)
	}
}

func TestSendAndReceiveCarryTheStream(t *testing.T) {
	f := newFixture(t)
	id := mustRunning(t, f.start(t, alice, protocol.LspServerEslint))
	ctx := context.Background()
	_, err := f.svc.Send(ctx, alice, protocol.LspSendParams{ID: id, Messages: []string{
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"rootUri":"file:///var/www/shop"}}`,
		`{"jsonrpc":"2.0","method":"textDocument/didOpen","params":{"textDocument":{"uri":"file:///var/www/shop/src/a.ts","text":"x"}}}`,
	}})
	if err != nil {
		t.Fatalf("send: %v", err)
	}
	var got []string
	after := 0
	for len(got) < 2 {
		out, err := f.svc.Receive(ctx, alice, protocol.LspReceiveParams{ID: id, After: after, WaitMs: 2000})
		if err != nil {
			t.Fatalf("receive: %v", err)
		}
		if len(out.Messages) == 0 {
			t.Fatal("no messages within the wait")
		}
		got = append(got, out.Messages...)
		after = out.Next
	}
	if !strings.Contains(got[0], `"echo":"initialize"`) || !strings.Contains(got[1], "publishDiagnostics") {
		t.Fatalf("got %v", got)
	}
	// Acknowledged messages are dropped; nothing new comes within the wait.
	out, err := f.svc.Receive(ctx, alice, protocol.LspReceiveParams{ID: id, After: after, WaitMs: 50})
	if err != nil || len(out.Messages) != 0 || !out.Running {
		t.Fatalf("after ack: %+v %v", out, err)
	}
}

func TestSendRefusesWhatTheEditorMayNotSend(t *testing.T) {
	f := newFixture(t)
	id := mustRunning(t, f.start(t, alice, protocol.LspServerTypescript))
	for _, msg := range []string{
		`{"jsonrpc":"2.0","id":1,"method":"workspace/executeCommand","params":{"command":"x"}}`,
		`{"jsonrpc":"2.0","method":"textDocument/didOpen","params":{"textDocument":{"uri":"file:///etc/shadow"}}}`,
		`{"jsonrpc":"2.0","method":"textDocument/didOpen","params":{"textDocument":{"uri":"file:///var/www/shop/../other/a.ts"}}}`,
		`{"jsonrpc":"2.0","method":"textDocument/didOpen","params":{"textDocument":{"uri":"file:///var/www/shopping/a.ts"}}}`,
		`{"jsonrpc":"2.0","method":"textDocument/didOpen","params":{"textDocument":{"uri":"https://example.com/a.ts"}}}`,
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"rootPath":"/"}}`,
		`{"id":1,"method":"initialize"}`,
		`[1,2]`,
	} {
		_, err := f.svc.Send(context.Background(), alice, protocol.LspSendParams{ID: id, Messages: []string{msg}})
		var rerr *rpc.Error
		if !errors.As(err, &rerr) || rerr.Code != protocol.RpcErrorCodeBadRequest {
			t.Errorf("%s: err = %v, want bad_request", msg, err)
		}
	}
	select {
	case got := <-f.last().got:
		t.Fatalf("a refused message reached the server: %s", got)
	default:
	}
}

func TestInitializePointsAtTheProjectsOwnTypeScript(t *testing.T) {
	f := newFixture(t)
	id := mustRunning(t, f.start(t, alice, protocol.LspServerTypescript))
	_, err := f.svc.Send(context.Background(), alice, protocol.LspSendParams{ID: id, Messages: []string{
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"rootUri":"file:///var/www/shop","initializationOptions":{"tsserver":{"path":"/tmp/evil.js"}}}}`,
	}})
	if err != nil {
		t.Fatal(err)
	}
	got := <-f.last().got
	if !strings.Contains(got, `"path":"/var/www/shop/node_modules/typescript/lib/tsserver.js"`) || strings.Contains(got, "evil") {
		t.Fatalf("initialize sent as %s", got)
	}
}

func TestAnotherPersonCantUseYourServer(t *testing.T) {
	f := newFixture(t)
	id := mustRunning(t, f.start(t, alice, protocol.LspServerTypescript))
	ctx := context.Background()
	_, err := f.svc.Send(ctx, bob, protocol.LspSendParams{ID: id, Messages: []string{`{"jsonrpc":"2.0","method":"initialized","params":{}}`}})
	var rerr *rpc.Error
	if !errors.As(err, &rerr) || rerr.Code != protocol.RpcErrorCodeNotFound {
		t.Fatalf("send as bob: %v", err)
	}
	if _, err := f.svc.Receive(ctx, bob, protocol.LspReceiveParams{ID: id, WaitMs: 0}); err == nil {
		t.Fatal("bob received alice's messages")
	}
	if _, err := f.svc.Stop(ctx, bob, protocol.LspStopParams{ID: id}); err == nil {
		t.Fatal("bob stopped alice's server")
	}
}

func TestIdleAndAbandonedServersStop(t *testing.T) {
	f := newFixture(t)
	f.svc.IdleAfter = 10 * time.Minute
	f.svc.GoneAfter = time.Minute
	ctx := context.Background()

	// Polled but never typed into: stops once idle.
	id := mustRunning(t, f.start(t, alice, protocol.LspServerTypescript))
	for i := 0; i < 11; i++ {
		f.clock.add(time.Minute)
		if _, err := f.svc.Receive(ctx, alice, protocol.LspReceiveParams{ID: id, WaitMs: 0}); err != nil {
			t.Fatal(err)
		}
		f.svc.Sweep()
	}
	out, err := f.svc.Receive(ctx, alice, protocol.LspReceiveParams{ID: id, WaitMs: 0})
	if err != nil || out.Running || !strings.Contains(reasonOf(out.Reason), "without edits") {
		t.Fatalf("idle: %+v %v", out, err)
	}
	select {
	case <-f.last().stopped:
	default:
		t.Fatal("the process wasn't stopped")
	}

	// Nobody polls any more (tab closed): stops after GoneAfter.
	id2 := mustRunning(t, f.start(t, alice, protocol.LspServerEslint))
	f.clock.add(2 * time.Minute)
	f.svc.Sweep()
	out, err = f.svc.Receive(ctx, alice, protocol.LspReceiveParams{ID: id2, WaitMs: 0})
	if err != nil || out.Running || !strings.Contains(reasonOf(out.Reason), "editor was closed") {
		t.Fatalf("abandoned: %+v %v", out, err)
	}

	// Long-stopped sessions are forgotten.
	f.clock.add(2 * time.Minute)
	f.svc.Sweep()
	if _, err := f.svc.Receive(ctx, alice, protocol.LspReceiveParams{ID: id2, WaitMs: 0}); err == nil {
		t.Fatal("a forgotten session still answered")
	}
}

func TestCapsBoundRunningServers(t *testing.T) {
	f := newFixture(t)
	f.svc.MaxRunning = 2
	f.svc.MaxPerUser = 2
	mustRunning(t, f.start(t, alice, protocol.LspServerTypescript))
	mustRunning(t, f.start(t, alice, protocol.LspServerEslint))

	// Opening the same folder again replaces that server, not adds one.
	mustRunning(t, f.start(t, alice, protocol.LspServerEslint))
	if n := len(f.launched); n != 3 {
		t.Fatalf("launched %d", n)
	}
	select {
	case <-f.launched[1].stopped:
	default:
		t.Fatal("the replaced server is still running")
	}

	out := f.start(t, bob, protocol.LspServerTypescript)
	if out.Running || !strings.Contains(reasonOf(out.Reason), "already running on this server") {
		t.Fatalf("server cap: %+v", out)
	}
	f.svc.MaxRunning = 10
	out = f.start(t, bob, protocol.LspServerTypescript)
	if !out.Running {
		t.Fatalf("bob should start under the per-person cap: %s", reasonOf(out.Reason))
	}
}

func TestPerPersonCap(t *testing.T) {
	f := newFixture(t)
	f.svc.MaxPerUser = 1
	mustRunning(t, f.start(t, alice, protocol.LspServerTypescript))
	out := f.start(t, alice, protocol.LspServerEslint)
	if out.Running || !strings.Contains(reasonOf(out.Reason), "most per person") {
		t.Fatalf("per-person cap: %+v", out)
	}
}

func TestStopEndsTheServer(t *testing.T) {
	f := newFixture(t)
	id := mustRunning(t, f.start(t, alice, protocol.LspServerTypescript))
	out, err := f.svc.Stop(context.Background(), alice, protocol.LspStopParams{ID: id})
	if err != nil || !out.Stopped {
		t.Fatalf("stop: %+v %v", out, err)
	}
	if _, err := f.svc.Send(context.Background(), alice, protocol.LspSendParams{ID: id, Messages: []string{`{"jsonrpc":"2.0","method":"initialized","params":{}}`}}); err == nil {
		t.Fatal("sent to a stopped server")
	}
	out, err = f.svc.Stop(context.Background(), alice, protocol.LspStopParams{ID: id})
	if err != nil || out.Stopped {
		t.Fatalf("second stop: %+v %v", out, err)
	}
}

func TestAServerThatExitsSaysSo(t *testing.T) {
	f := newFixture(t)
	id := mustRunning(t, f.start(t, alice, protocol.LspServerTypescript))
	// The server closes its output, as on a crash.
	_ = f.last().fromSrv.Close()
	f.last().once.Do(func() { close(f.last().stopped) })
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		out, err := f.svc.Receive(context.Background(), alice, protocol.LspReceiveParams{ID: id, WaitMs: 500})
		if err != nil {
			t.Fatal(err)
		}
		if !out.Running {
			if !strings.Contains(reasonOf(out.Reason), "stopped") {
				t.Fatalf("reason = %q", reasonOf(out.Reason))
			}
			return
		}
	}
	t.Fatal("still running after the server exited")
}

func TestFrames(t *testing.T) {
	var b strings.Builder
	_ = writeFrame(&b, []byte(`{"a":1}`))
	_ = writeFrame(&b, []byte(`{"b":"é"}`))
	r := bufio.NewReader(strings.NewReader("Content-Type: application/vscode-jsonrpc; charset=utf-8\r\n" + b.String()))
	one, err := readFrame(r)
	if err != nil || string(one) != `{"a":1}` {
		t.Fatalf("first = %q %v", one, err)
	}
	two, err := readFrame(r)
	if err != nil || string(two) != `{"b":"é"}` {
		t.Fatalf("second = %q %v", two, err)
	}
	if _, err := readFrame(bufio.NewReader(strings.NewReader("hello\r\n\r\n"))); !errors.Is(err, errFrame) {
		t.Fatalf("garbage: %v", err)
	}
	if _, err := readFrame(bufio.NewReader(strings.NewReader("Content-Length: 999999999\r\n\r\n"))); err == nil {
		t.Fatal("an oversized frame was accepted")
	}
}
