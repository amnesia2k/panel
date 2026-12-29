package terminal

import (
	"bufio"
	"context"
	"errors"
	"io"
	"io/fs"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"panel/helper/internal/audit"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// fakePTY stands in for /dev/ptmx: the test plays the shell, writing its
// output with emit and reading what was typed from typed.
type fakePTY struct {
	outR *io.PipeReader
	outW *io.PipeWriter
	inR  *io.PipeReader
	inW  *io.PipeWriter

	mu      sync.Mutex
	size    [2]int
	hungUp  chan struct{}
	hupOnce sync.Once
}

func newFakePTY() *fakePTY {
	p := &fakePTY{hungUp: make(chan struct{})}
	p.outR, p.outW = io.Pipe()
	p.inR, p.inW = io.Pipe()
	return p
}

func (p *fakePTY) Read(b []byte) (int, error)  { return p.outR.Read(b) }
func (p *fakePTY) Write(b []byte) (int, error) { return p.inW.Write(b) }
func (p *fakePTY) Resize(c, r int) error {
	p.mu.Lock()
	p.size = [2]int{c, r}
	p.mu.Unlock()
	return nil
}
func (p *fakePTY) Foreground() (int, error) { return 4242, nil }
func (p *fakePTY) Name() string             { return "/dev/pts/7" }
func (p *fakePTY) GiveTo(uint32) error      { return nil }
func (p *fakePTY) Hangup() {
	p.hupOnce.Do(func() {
		close(p.hungUp)
		_ = p.outR.Close()
		_ = p.inR.Close()
	})
}
func (p *fakePTY) Close() { p.Hangup() }

// send is emit for another goroutine: no t.Fatal there.
func (p *fakePTY) send(s string) { _, _ = p.outW.Write([]byte(s)) }

func (p *fakePTY) emit(t *testing.T, s string) {
	t.Helper()
	if _, err := p.outW.Write([]byte(s)); err != nil {
		t.Fatalf("emit: %v", err)
	}
}

type fakeShell struct {
	pty       *fakePTY
	spec      Spec
	exit      chan struct{}
	exitOnce  sync.Once
	ignoreHUP bool
	killed    chan int
}

func (f *fakeShell) quit() { f.exitOnce.Do(func() { close(f.exit) }) }

type harness struct {
	t      *testing.T
	s      *Service
	mu     sync.Mutex
	shells []*fakeShell
	live   map[string]bool
	events []audit.Event
	now    time.Time
	// ignoreHUP makes the next shells ignore the hang-up.
	ignoreHUP bool
}

func newHarness(t *testing.T) *harness {
	h := &harness{t: t, live: map[string]bool{"ticket-a": true, "ticket-b": true}, now: time.Date(2026, 12, 28, 10, 0, 0, 0, time.UTC)}
	var pending *fakePTY
	h.s = &Service{
		StateDir:  t.TempDir(),
		HelperBin: "/opt/panel/current/bin/panel-helper",
		OpenPTY: func() (PTY, error) {
			pending = newFakePTY()
			return pending, nil
		},
		Launch: func(spec Spec) (*Process, error) {
			h.mu.Lock()
			sh := &fakeShell{pty: pending, spec: spec, exit: make(chan struct{}), ignoreHUP: h.ignoreHUP, killed: make(chan int, 1)}
			h.shells = append(h.shells, sh)
			h.mu.Unlock()
			if !sh.ignoreHUP {
				go func() { <-sh.pty.hungUp; sh.quit() }()
			}
			return &Process{
				Wait:        func() error { <-sh.exit; return nil },
				KillSession: func(fg int) { sh.killed <- fg; sh.quit() },
			}, nil
		},
		Lookup: func(name string) (Account, error) {
			switch name {
			case "alice":
				return Account{Name: "alice", UID: 1000, GID: 1000, Home: "/home/alice", Shell: "/bin/zsh", Groups: []uint32{1000, 27}}, nil
			case "bob":
				return Account{Name: "bob", UID: 1001, GID: 1001, Home: "/home/bob", Shell: "/bin/bash", Groups: []uint32{1001}}, nil
			case "root":
				return Account{Name: "root", UID: 0, GID: 0, Home: "/root", Shell: "/bin/bash", Groups: []uint32{0}}, nil
			}
			return Account{}, errors.New("no such user")
		},
		Stat:   fakeTree,
		Exists: func(p string) bool { return p == "/bin/zsh" || p == "/bin/bash" || p == "/bin/sh" },
		TicketLive: func(ticket string) bool {
			h.mu.Lock()
			defer h.mu.Unlock()
			return h.live[ticket]
		},
		Audit: func(e audit.Event) {
			h.mu.Lock()
			h.events = append(h.events, e)
			h.mu.Unlock()
		},
		Now: func() time.Time {
			h.mu.Lock()
			defer h.mu.Unlock()
			return h.now
		},
		Grace: 50 * time.Millisecond,
	}
	if err := h.s.saveSettings(protocol.TerminalSettings{Enabled: true, Admins: true, Accounts: []string{"bob"}, IdleMinutes: 30}); err != nil {
		t.Fatal(err)
	}
	return h
}

func (h *harness) advance(d time.Duration) {
	h.mu.Lock()
	h.now = h.now.Add(d)
	h.mu.Unlock()
}

func (h *harness) shell(i int) *fakeShell {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.shells[i]
}

func (h *harness) actions() []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	var out []string
	for _, e := range h.events {
		out = append(out, e.Action)
	}
	return out
}

var alice = rpc.Caller{User: "alice", Role: protocol.RoleAdmin, Ticket: "ticket-a"}
var bob = rpc.Caller{User: "bob", Role: protocol.RoleViewer, Ticket: "ticket-b"}

func (h *harness) open(c rpc.Caller, p protocol.TerminalOpenParams) (protocol.TerminalOpenResult, error) {
	if p.Cols == 0 {
		p.Cols, p.Rows = 80, 24
	}
	if p.Mode == "" {
		p.Mode = protocol.TerminalModeSelf
	}
	p.RemoteIp = "203.0.113.5"
	return h.s.Open(context.Background(), c, p)
}

func (h *harness) mustOpen(c rpc.Caller) protocol.TerminalOpenResult {
	h.t.Helper()
	res, err := h.open(c, protocol.TerminalOpenParams{})
	if err != nil {
		h.t.Fatal(err)
	}
	return res
}

// attach connects a pipe as the API would and returns the API's end.
func (h *harness) attach(c rpc.Caller, id, key string) (net.Conn, protocol.TerminalAttachResult) {
	h.t.Helper()
	hj, err := h.s.Attach(context.Background(), c, protocol.TerminalAttachParams{ID: id, ResumeKey: key})
	if err != nil {
		h.t.Fatal(err)
	}
	api, helper := net.Pipe()
	hj.Take(helper, bufio.NewReader(helper))
	return api, hj.Result
}

func readN(t *testing.T, c net.Conn, n int) string {
	t.Helper()
	_ = c.SetReadDeadline(time.Now().Add(2 * time.Second))
	buf := make([]byte, n)
	if _, err := io.ReadFull(c, buf); err != nil {
		t.Fatalf("read %d bytes: %v (got %q)", n, err, buf)
	}
	return string(buf)
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func rpcCode(err error) protocol.RpcErrorCode {
	var e *rpc.Error
	if errors.As(err, &e) {
		return e.Code
	}
	return ""
}

func (h *harness) count(c rpc.Caller) int {
	res, _ := h.s.List(context.Background(), c, rpc.NoParams{})
	return len(res.Terminals)
}

// ─── Tests ──────────────────────────────────────────────────────────

func TestOpenStartsTheAccountsLoginShellInRoot(t *testing.T) {
	h := newHarness(t)
	res := h.mustOpen(alice)
	sh := h.shell(0)
	if sh.spec.Account.Name != "alice" || sh.spec.Shell != "/bin/zsh" || sh.spec.Dir != "/" || sh.spec.TTY != "/dev/pts/7" {
		t.Fatalf("spec: %+v", sh.spec)
	}
	if res.Terminal.Root || res.Terminal.Account != "alice" || res.Notice != nil || len(res.ResumeKey) != 43 {
		t.Fatalf("result: %+v", res)
	}
	if got := h.actions(); len(got) != 1 || got[0] != "terminal.start" {
		t.Fatalf("audit: %v", got)
	}
}

func TestReattachReplaysOutputAndTakesOver(t *testing.T) {
	h := newHarness(t)
	res := h.mustOpen(alice)
	sh := h.shell(0)
	sh.pty.emit(t, "hello ")
	h.waitKept(res.Terminal.ID, 6)
	first, att := h.attach(alice, res.Terminal.ID, res.ResumeKey)
	if att.ReplayBytes != 6 {
		t.Fatalf("replay: %+v", att)
	}
	if got := readN(t, first, 6); got != "hello " {
		t.Fatalf("replay: %q", got)
	}
	go sh.pty.send("world")
	if got := readN(t, first, 5); got != "world" {
		t.Fatalf("live: %q", got)
	}

	// Typing reaches the shell.
	go func() { _, _ = first.Write([]byte("ls\r")) }()
	typed := make([]byte, 3)
	if _, err := io.ReadFull(sh.pty.inR, typed); err != nil || string(typed) != "ls\r" {
		t.Fatalf("typed %q %v", typed, err)
	}

	// A reload: the second connection gets everything kept, the first is closed.
	second, att2 := h.attach(alice, res.Terminal.ID, res.ResumeKey)
	if att2.ReplayBytes != 11 {
		t.Fatalf("replay bytes %d", att2.ReplayBytes)
	}
	if got := readN(t, second, 11); got != "hello world" {
		t.Fatalf("second replay: %q", got)
	}
	_ = first.SetReadDeadline(time.Now().Add(time.Second))
	if _, err := first.Read(make([]byte, 1)); err == nil {
		t.Fatal("the first connection should be closed")
	}
	waitFor(t, "the terminal to show as attached", func() bool { return h.attachedState(res.Terminal.ID) })
}

// waitKept waits until the pump has stored n bytes of output.
func (h *harness) waitKept(id string, n uint64) {
	h.s.mu.Lock()
	term := h.s.terminals[id]
	h.s.mu.Unlock()
	waitFor(h.t, "output to be kept", func() bool {
		term.outMu.Lock()
		defer term.outMu.Unlock()
		return term.ring.Total() >= n
	})
}

func (h *harness) attachedState(id string) bool {
	res, _ := h.s.List(context.Background(), alice, rpc.NoParams{})
	for _, t := range res.Terminals {
		if t.ID == id {
			return t.Attached
		}
	}
	return false
}

func TestAttachNeedsTheResumeKeyAndTheSameLogin(t *testing.T) {
	h := newHarness(t)
	res := h.mustOpen(alice)
	_, err := h.s.Attach(context.Background(), alice, protocol.TerminalAttachParams{ID: res.Terminal.ID, ResumeKey: "wrong"})
	if rpcCode(err) != protocol.RpcErrorCodeForbidden {
		t.Fatalf("wrong key: %v", err)
	}
	otherLogin := alice
	otherLogin.Ticket = "ticket-c"
	_, err = h.s.Attach(context.Background(), otherLogin, protocol.TerminalAttachParams{ID: res.Terminal.ID, ResumeKey: res.ResumeKey})
	if rpcCode(err) != protocol.RpcErrorCodeNotFound {
		t.Fatalf("another login: %v", err)
	}
	if _, err := h.s.Resize(context.Background(), bob, protocol.TerminalResizeParams{ID: res.Terminal.ID, Cols: 90, Rows: 30}); rpcCode(err) != protocol.RpcErrorCodeNotFound {
		t.Fatalf("someone else's resize: %v", err)
	}
	if h.count(otherLogin) != 0 || h.count(alice) != 1 {
		t.Fatal("list shows only this login's terminals")
	}
}

func TestLogoutEndsTheLoginsTerminals(t *testing.T) {
	h := newHarness(t)
	res := h.mustOpen(alice)
	api, _ := h.attach(alice, res.Terminal.ID, res.ResumeKey)
	h.mustOpen(bob)
	h.mu.Lock()
	h.live["ticket-a"] = false
	h.mu.Unlock()
	h.s.TicketsChanged()
	// The tab is told why, then the stream ends.
	_ = api.SetReadDeadline(time.Now().Add(2 * time.Second))
	msg, _ := io.ReadAll(api)
	if !strings.Contains(string(msg), "the panel login ended") {
		t.Fatalf("closing line: %q", msg)
	}
	waitFor(t, "alice's terminal to go", func() bool { return h.count(alice) == 0 })
	if h.count(bob) != 1 {
		t.Fatal("bob's terminal is another login and stays")
	}
	waitFor(t, "the end audit", func() bool {
		a := h.actions()
		return a[len(a)-1] == "terminal.end"
	})
}

func TestAHungUpShellThatKeepsRunningIsKilled(t *testing.T) {
	h := newHarness(t)
	h.ignoreHUP = true
	res := h.mustOpen(alice)
	if _, err := h.s.Close(context.Background(), alice, protocol.TerminalCloseParams{ID: res.Terminal.ID}); err != nil {
		t.Fatal(err)
	}
	select {
	case fg := <-h.shell(0).killed:
		if fg != 4242 {
			t.Fatalf("foreground group %d", fg)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("the session was never killed")
	}
	waitFor(t, "the terminal to go", func() bool { return h.count(alice) == 0 })
	if again, _ := h.s.Close(context.Background(), alice, protocol.TerminalCloseParams{ID: res.Terminal.ID}); again.Closed {
		t.Fatal("closing twice reports false")
	}
}

func TestShellExitingEndsTheTerminal(t *testing.T) {
	h := newHarness(t)
	res := h.mustOpen(alice)
	api, _ := h.attach(alice, res.Terminal.ID, res.ResumeKey)
	go func() {
		h.shell(0).pty.send("logout\r\n")
		h.shell(0).quit()
	}()
	_ = api.SetReadDeadline(time.Now().Add(2 * time.Second))
	all, _ := io.ReadAll(api)
	if !strings.HasPrefix(string(all), "logout\r\n") || !strings.Contains(string(all), "the shell exited") {
		t.Fatalf("stream: %q", all)
	}
	waitFor(t, "the terminal to go", func() bool { return h.count(alice) == 0 })
}

func TestCapsPerPersonAndServer(t *testing.T) {
	h := newHarness(t)
	for i := 0; i < MaxPerPerson; i++ {
		h.mustOpen(alice)
	}
	if _, err := h.open(alice, protocol.TerminalOpenParams{}); rpcCode(err) != protocol.RpcErrorCodeConflict || !strings.Contains(err.Error(), "per person") {
		t.Fatalf("fifth: %v", err)
	}
	// Bob's three and two placeholders for a third person fill the server.
	for i := 0; i < 3; i++ {
		h.mustOpen(bob)
	}
	h.s.mu.Lock()
	for len(h.s.terminals) < MaxPerServer {
		id := newID()
		h.s.terminals[id] = &terminal{id: id, user: "carol"}
	}
	h.s.mu.Unlock()
	if _, err := h.open(bob, protocol.TerminalOpenParams{}); rpcCode(err) != protocol.RpcErrorCodeConflict || !strings.Contains(err.Error(), "on this server") {
		t.Fatalf("eleventh: %v", err)
	}
}

func TestWhoMayOpenOne(t *testing.T) {
	h := newHarness(t)
	carol := rpc.Caller{User: "carol", Role: protocol.RoleViewer, Ticket: "ticket-a"}
	if _, err := h.open(carol, protocol.TerminalOpenParams{}); rpcCode(err) != protocol.RpcErrorCodeForbidden {
		t.Fatalf("an unlisted viewer: %v", err)
	}
	if _, err := h.open(bob, protocol.TerminalOpenParams{Mode: protocol.TerminalModeRoot}); rpcCode(err) != protocol.RpcErrorCodeForbidden {
		t.Fatalf("a viewer's root shell: %v", err)
	}
	res, err := h.open(alice, protocol.TerminalOpenParams{Mode: protocol.TerminalModeRoot})
	if err != nil || !res.Terminal.Root || h.shell(0).spec.Account.Name != "root" {
		t.Fatalf("an admin's root shell: %+v %v", res, err)
	}
	st, _ := h.s.Status(context.Background(), bob, rpc.NoParams{})
	if !st.Allowed || st.CanRoot {
		t.Fatalf("bob's status: %+v", st)
	}
	if err := h.s.saveSettings(DefaultSettings()); err != nil {
		t.Fatal(err)
	}
	st, _ = h.s.Status(context.Background(), alice, rpc.NoParams{})
	if st.Allowed || st.Enabled || st.Reason == nil {
		t.Fatalf("off: %+v", st)
	}
}

func TestSecondStepIsAskedFor(t *testing.T) {
	h := newHarness(t)
	var got *string
	h.s.SecondStep = func(ticket, user string, code *string, ip string) error {
		got = code
		if code == nil {
			return rpc.Errorf(protocol.RpcErrorCodeTotpRequired, "Enter the 6-digit code from your authenticator app.")
		}
		return nil
	}
	if _, err := h.open(alice, protocol.TerminalOpenParams{}); rpcCode(err) != protocol.RpcErrorCodeTotpRequired {
		t.Fatalf("no code: %v", err)
	}
	code := "123456"
	if _, err := h.open(alice, protocol.TerminalOpenParams{TotpCode: &code}); err != nil || got == nil || *got != code {
		t.Fatalf("with code: %v", err)
	}
}

func TestStartFolderFallsBackToRoot(t *testing.T) {
	h := newHarness(t)
	dir := "/root"
	res, err := h.open(alice, protocol.TerminalOpenParams{Dir: &dir})
	if err != nil || res.Terminal.Dir != "/" || res.Notice == nil || !strings.Contains(*res.Notice, "alice can't open /root") {
		t.Fatalf("%+v %v", res, err)
	}
	app := "/srv/app/../app"
	res, _ = h.open(alice, protocol.TerminalOpenParams{Dir: &app})
	if res.Terminal.Dir != "/srv/app" || res.Notice != nil {
		t.Fatalf("app: %+v", res)
	}
	home := true
	res, _ = h.open(alice, protocol.TerminalOpenParams{Home: &home})
	if res.Terminal.Dir != "/home/alice" {
		t.Fatalf("home: %+v", res)
	}
	rootDir := "/root"
	res, _ = h.open(alice, protocol.TerminalOpenParams{Mode: protocol.TerminalModeRoot, Dir: &rootDir})
	if res.Terminal.Dir != "/root" || res.Notice != nil {
		t.Fatalf("root shell in /root: %+v", res)
	}
}

func TestDetachedAndIdleTerminalsEnd(t *testing.T) {
	h := newHarness(t)
	idle := h.mustOpen(alice)
	kept := h.mustOpen(alice)
	api, _ := h.attach(alice, kept.Terminal.ID, kept.ResumeKey)
	defer api.Close()
	h.advance(DetachedFor + time.Minute)
	// Typing keeps the attached one going (once the shell has spoken:
	// typing waits for its first output).
	h.shell(1).pty.emit(t, "$ ")
	readN(t, api, 2)
	go func() { _, _ = api.Write([]byte("x")) }()
	_, _ = io.ReadFull(h.shell(1).pty.inR, make([]byte, 1))
	h.s.Sweep()
	waitFor(t, "the detached one to end", func() bool { return h.count(alice) == 1 })
	res, _ := h.s.List(context.Background(), alice, rpc.NoParams{})
	if res.Terminals[0].ID != kept.Terminal.ID {
		t.Fatal("the wrong terminal ended")
	}
	_ = idle
	h.advance(31 * time.Minute)
	h.s.Sweep()
	waitFor(t, "the idle one to end", func() bool { return h.count(alice) == 0 })
}

// The pump writes to the browser's connection and stops reading the pty
// while that write is stuck, so the shell is held back, not buffered.
func TestBackpressureStopsReadingThePTY(t *testing.T) {
	h := newHarness(t)
	res := h.mustOpen(alice)
	api, _ := h.attach(alice, res.Terminal.ID, res.ResumeKey)
	// The connection is taken over in a goroutine: until then the pump has
	// nowhere to block, so "a" would only go to the replay buffer.
	waitFor(t, "the connection attached", func() bool { return h.attachedState(res.Terminal.ID) })
	sh := h.shell(0)
	sh.pty.emit(t, "a") // read by the pump, which now blocks writing it
	second := make(chan struct{})
	go func() {
		sh.pty.send("b")
		close(second)
	}()
	select {
	case <-second:
		t.Fatal("the pump kept reading while the browser was behind")
	case <-time.After(150 * time.Millisecond):
	}
	if got := readN(t, api, 1); got != "a" {
		t.Fatalf("got %q", got)
	}
	select {
	case <-second:
	case <-time.After(2 * time.Second):
		t.Fatal("reading resumed after the browser caught up")
	}
	if got := readN(t, api, 1); got != "b" {
		t.Fatalf("got %q", got)
	}
}

func TestResizeReachesThePTYAndRecording(t *testing.T) {
	h := newHarness(t)
	set, _ := h.s.loadSettings()
	set.Recording = true
	_ = h.s.saveSettings(set)
	res := h.mustOpen(alice)
	if !res.Terminal.Recording {
		t.Fatal("recording should be on")
	}
	if _, err := h.s.Resize(context.Background(), alice, protocol.TerminalResizeParams{ID: res.Terminal.ID, Cols: 120, Rows: 40}); err != nil {
		t.Fatal(err)
	}
	sh := h.shell(0)
	sh.pty.mu.Lock()
	size := sh.pty.size
	sh.pty.mu.Unlock()
	if size != [2]int{120, 40} {
		t.Fatalf("size %v", size)
	}
	if _, err := h.s.Resize(context.Background(), alice, protocol.TerminalResizeParams{ID: res.Terminal.ID, Cols: 5000, Rows: 40}); rpcCode(err) != protocol.RpcErrorCodeBadRequest {
		t.Fatalf("out of range: %v", err)
	}
	sh.pty.emit(t, "héllo")
	h.waitKept(res.Terminal.ID, 6)
	_, _ = h.s.Close(context.Background(), alice, protocol.TerminalCloseParams{ID: res.Terminal.ID})
	waitFor(t, "the terminal to go", func() bool { return h.count(alice) == 0 })
	files, _ := filepath.Glob(filepath.Join(h.s.StateDir, "recordings", "*-alice-*.cast"))
	if len(files) != 1 {
		t.Fatalf("recordings: %v", files)
	}
	data, _ := os.ReadFile(files[0])
	lines := strings.Split(strings.TrimSpace(string(data)), "\n")
	if len(lines) != 3 || !strings.HasPrefix(lines[0], `{"version":2,"width":80,"height":24,`) ||
		!strings.Contains(lines[1], `"r","120x40"]`) || !strings.Contains(lines[2], `"o","héllo"]`) {
		t.Fatalf("cast file:\n%s", data)
	}
}

func TestSettingsValidation(t *testing.T) {
	h := newHarness(t)
	ctx := context.Background()
	if _, err := h.s.SettingsSet(ctx, alice, protocol.TerminalSettings{Enabled: true, IdleMinutes: 60, Accounts: []string{}}); rpcCode(err) != protocol.RpcErrorCodeBadRequest {
		t.Fatalf("idle 60: %v", err)
	}
	if _, err := h.s.SettingsSet(ctx, alice, protocol.TerminalSettings{Enabled: true, IdleMinutes: 30, Accounts: []string{"Bad Name"}}); rpcCode(err) != protocol.RpcErrorCodeBadRequest {
		t.Fatalf("bad name: %v", err)
	}
	if _, err := h.s.SettingsSet(ctx, alice, protocol.TerminalSettings{Enabled: true, IdleMinutes: 30, Accounts: []string{"root"}}); rpcCode(err) != protocol.RpcErrorCodeBadRequest {
		t.Fatalf("root: %v", err)
	}
	got, err := h.s.SettingsSet(ctx, alice, protocol.TerminalSettings{Enabled: true, Admins: false, IdleMinutes: 10, Accounts: []string{"zed", "bob", "bob"}})
	if err != nil || strings.Join(got.Accounts, ",") != "bob,zed" {
		t.Fatalf("saved %+v %v", got, err)
	}
	back, _ := h.s.Settings(ctx, alice, rpc.NoParams{})
	if back.Admins || back.IdleMinutes != 10 {
		t.Fatalf("read back %+v", back)
	}
	if ok, _ := mayUse(back, "alice", protocol.RoleAdmin); ok {
		t.Fatal("admins are off")
	}
	fresh := &Service{StateDir: t.TempDir()}
	def, _ := fresh.loadSettings()
	if def.Enabled || !def.Admins || def.IdleMinutes != 30 || def.Recording {
		t.Fatalf("defaults %+v", def)
	}
}

func TestSystemdRunArgs(t *testing.T) {
	args := strings.Join(systemdRunArgs(Spec{
		Unit: "panel-term-abc", Account: Account{Name: "alice", UID: 1000, GID: 1000}, Shell: "/bin/zsh", Dir: "/srv/app",
		TTY: "/dev/pts/7", Env: []string{"TERM=xterm-256color"}, HelperBin: "/opt/panel/current/bin/panel-helper",
	}), " ")
	for _, want := range []string{
		"--wait", "--unit=panel-term-abc", "--property=User=alice", "--property=PAMName=panel-terminal",
		"--property=TTYPath=/dev/pts/7", "--property=StandardInput=tty", "--property=UtmpIdentifier=pts/7",
		"--property=WorkingDirectory=/srv/app", "--property=KillMode=control-group", "--property=TimeoutStopSec=5s", "--setenv=TERM=xterm-256color",
		"-- /opt/panel/current/bin/panel-helper shell-exec 1000 1000 /bin/zsh",
	} {
		if !strings.Contains(args, want) {
			t.Errorf("missing %q in %s", want, args)
		}
	}
	if strings.Contains(args, "NoNewPrivileges") {
		t.Error("sudo must keep working in the terminal")
	}
}

func fakeTree(p string) (DirStat, error) {
	dirs := map[string]DirStat{
		"/":           {IsDir: true, Mode: fs.ModeDir | 0o755},
		"/root":       {IsDir: true, Mode: fs.ModeDir | 0o700},
		"/home":       {IsDir: true, Mode: fs.ModeDir | 0o755},
		"/home/alice": {IsDir: true, Mode: fs.ModeDir | 0o750, UID: 1000, GID: 1000},
		"/srv":        {IsDir: true, Mode: fs.ModeDir | 0o755},
		"/srv/app":    {IsDir: true, Mode: fs.ModeDir | 0o770, UID: 1002, GID: 27},
		"/srv/secret": {IsDir: true, Mode: fs.ModeDir | 0o770, UID: 1002, GID: 50},
		"/etc/passwd": {IsDir: false, Mode: 0o644},
		"/etc":        {IsDir: true, Mode: fs.ModeDir | 0o755},
	}
	st, ok := dirs[p]
	if !ok {
		return DirStat{}, fs.ErrNotExist
	}
	return st, nil
}

// Keys sent before the shell's first output wait for it: systemd resets
// the terminal before the shell starts, which would drop them.
func TestTypingWaitsForTheShellsFirstOutput(t *testing.T) {
	h := newHarness(t)
	res := h.mustOpen(alice)
	sh := h.shell(0)
	conn, _ := h.attach(alice, res.Terminal.ID, res.ResumeKey)
	defer conn.Close()
	go func() { _, _ = conn.Write([]byte("echo hi\r")) }()
	got := make(chan string, 1)
	go func() {
		b := make([]byte, 8)
		_, _ = io.ReadFull(sh.pty.inR, b)
		got <- string(b)
	}()
	select {
	case s := <-got:
		t.Fatalf("typing reached the shell before it spoke: %q", s)
	case <-time.After(100 * time.Millisecond):
	}
	sh.pty.emit(t, "$ ")
	readN(t, conn, 2)
	select {
	case s := <-got:
		if s != "echo hi\r" {
			t.Fatalf("typed %q", s)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("typing never reached the shell after its prompt")
	}
}
