// Package terminal runs the browser terminal (PLAN.md 5.12): the logged-in
// account's own login shell on a pseudo-terminal, in its own transient
// systemd unit with a PAM login session, the same thing `ssh you@server`
// gives. The helper never reads or interprets what is typed: it only
// passes bytes between the pty and one attached connection, keeps the
// last 1 MiB of output for a tab that comes back, and ends the shell when
// the panel login behind it ends.
package terminal

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"net"
	"path/filepath"
	"sort"
	"sync"
	"time"

	"panel/helper/internal/audit"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

const (
	// MaxPerPerson and MaxPerServer cap running terminals, attached or not
	// (PLAN.md 5.12.2). Splits are tmux's job.
	MaxPerPerson = 4
	MaxPerServer = 10
	// DetachedFor is how long a shell with no tab keeps running: a reload
	// or a dropped connection comes back to it; after this it gets SIGHUP,
	// as when an SSH connection drops.
	DetachedFor = 15 * time.Minute
	// replaySize is the output kept for a tab that comes back.
	replaySize = 1 << 20
	// KillGrace is how long a hung-up session gets before SIGKILL.
	KillGrace = 5 * time.Second
	// sweepEvery is how often idle, detached and logged-out terminals are
	// looked for (a logout is also acted on at once, through OnRevoke).
	sweepEvery = 5 * time.Second
	// pruneEvery is how often old recordings are deleted.
	pruneEvery = time.Hour
	// touchEvery bounds how often typing refreshes the panel login.
	touchEvery = 30 * time.Second
	// readChunk is one read from the pty.
	readChunk = 32 << 10
	// drainAfterExit lets the shell's last output be read before the pty
	// closes, so "logout" and an error message aren't cut off.
	drainAfterExit = 150 * time.Millisecond
	// noticeWrite bounds writing the closing line to a stalled browser.
	noticeWrite    = time.Second
	resumeKeyBytes = 32
)

// Service implements the terminal.* methods.
type Service struct {
	StateDir string
	// HelperBin is this program, which the unit runs as `shell-exec`.
	HelperBin string
	Launch    Launcher
	OpenPTY   PTYOpener
	Lookup    AccountLookup
	Stat      StatFunc
	// Exists reports whether a shell is installed; nil means executable.
	Exists func(string) bool
	// TicketLive reports whether a panel login is still live (without
	// counting as use); TouchTicket counts typing as use.
	TicketLive  func(ticket string) bool
	TouchTicket func(ticket string) bool
	// SecondStep asks for the two-step code when the account has one
	// and this login hasn't given it in the last 5 minutes.
	SecondStep func(ticket, user string, code *string, remoteIP string) error
	Audit      func(audit.Event)
	Now        func() time.Time
	// Hostname titles recordings.
	Hostname string
	// Grace is how long a hung-up session gets before SIGKILL; zero
	// means KillGrace.
	Grace time.Duration

	mu        sync.Mutex
	terminals map[string]*terminal
}

// terminal is one running shell.
type terminal struct {
	id, user, ticket string
	resumeHash       [sha256.Size]byte
	account          Account
	shell, dir, ip   string
	root             bool
	started          time.Time
	pty              PTY
	proc             *Process
	rec              *recorder

	// outMu orders output: the pump's writes, and an attach's replay.
	outMu sync.Mutex
	ring  *ring

	mu         sync.Mutex
	conn       net.Conn
	cols, rows int
	detachedAt time.Time
	lastInput  time.Time
	lastTouch  time.Time
	// ready is set once the shell's unit started; until then the terminal
	// only holds its place under the caps.
	ready  bool
	ending bool
	reason string
	exited chan struct{}
	// spoke is closed at the shell's first output. Typing waits for it:
	// systemd resets the terminal before the shell starts (TTYReset=),
	// which drops what was typed into it, and the tab can send keys
	// (a quick Enter, a reconnecting script) before the prompt.
	spoke     chan struct{}
	spokeOnce sync.Once
}

// Register adds the terminal methods.
func (s *Service) Register(srv *rpc.Server) {
	rpc.Register(srv, protocol.MethodTerminalStatus, s.Status)
	rpc.Register(srv, protocol.MethodTerminalSettings, s.Settings)
	rpc.Register(srv, protocol.MethodTerminalSettingsSet, s.SettingsSet)
	rpc.Register(srv, protocol.MethodTerminalOpen, s.Open)
	rpc.Register(srv, protocol.MethodTerminalAttach, s.Attach)
	rpc.Register(srv, protocol.MethodTerminalResize, s.Resize)
	rpc.Register(srv, protocol.MethodTerminalClose, s.Close)
	rpc.Register(srv, protocol.MethodTerminalList, s.List)
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

func (s *Service) grace() time.Duration {
	if s.Grace > 0 {
		return s.Grace
	}
	return KillGrace
}

func (s *Service) record(e audit.Event) {
	if s.Audit != nil {
		s.Audit(e)
	}
}

// Run ends terminals nobody uses and prunes recordings until ctx ends,
// then ends every terminal.
func (s *Service) Run(ctx context.Context) {
	sweep := time.NewTicker(sweepEvery)
	defer sweep.Stop()
	prune := time.NewTicker(pruneEvery)
	defer prune.Stop()
	pruneRecordings(s.StateDir, s.now(), RecordingKeep)
	for {
		select {
		case <-ctx.Done():
			s.endAll("the panel's helper stopped")
			return
		case <-sweep.C:
			s.Sweep()
		case <-prune.C:
			pruneRecordings(s.StateDir, s.now(), RecordingKeep)
		}
	}
}

// TicketsChanged is told when a panel login was ended on purpose (logout,
// Settings › Sessions, a password change): its terminals end at once.
func (s *Service) TicketsChanged() {
	go s.endLoggedOut()
}

func (s *Service) endLoggedOut() {
	for _, t := range s.readyTerminals() {
		if s.TicketLive != nil && !s.TicketLive(t.ticket) {
			s.end(t, "the panel login ended (logged out, ended in Settings › Sessions, or the password changed)")
		}
	}
}

// Sweep ends detached, idle and logged-out terminals.
func (s *Service) Sweep() {
	set, err := s.loadSettings()
	idle := time.Duration(DefaultIdleMinutes) * time.Minute
	if err == nil {
		idle = time.Duration(set.IdleMinutes) * time.Minute
	}
	now := s.now()
	for _, t := range s.readyTerminals() {
		t.mu.Lock()
		detached := t.conn == nil && now.Sub(t.detachedAt) > DetachedFor
		quiet := now.Sub(t.lastInput) > idle
		t.mu.Unlock()
		switch {
		case s.TicketLive != nil && !s.TicketLive(t.ticket):
			s.end(t, "the panel login ended")
		case detached:
			s.end(t, fmt.Sprintf("no tab showed it for %d minutes", int(DetachedFor.Minutes())))
		case quiet:
			s.end(t, fmt.Sprintf("closed after %d minutes without typing", int(idle.Minutes())))
		}
	}
}

func (s *Service) snapshot() []*terminal {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]*terminal, 0, len(s.terminals))
	for _, t := range s.terminals {
		out = append(out, t)
	}
	return out
}

// readyTerminals are the ones whose shell has started.
func (s *Service) readyTerminals() []*terminal {
	var out []*terminal
	for _, t := range s.snapshot() {
		t.mu.Lock()
		ready := t.ready
		t.mu.Unlock()
		if ready {
			out = append(out, t)
		}
	}
	return out
}

func (s *Service) endAll(reason string) {
	for _, t := range s.readyTerminals() {
		s.end(t, reason)
	}
}

// ─── Settings ───────────────────────────────────────────────────────

// Status says whether the caller may open a terminal.
func (s *Service) Status(_ context.Context, c rpc.Caller, _ rpc.NoParams) (protocol.TerminalStatusResult, error) {
	set, err := s.loadSettings()
	if err != nil {
		return protocol.TerminalStatusResult{}, err
	}
	ok, reason := mayUse(set, c.User, c.Role)
	out := protocol.TerminalStatusResult{
		Enabled: set.Enabled, Allowed: ok, CanRoot: ok && c.Role == protocol.RoleAdmin,
		Recording: set.Recording, IdleMinutes: set.IdleMinutes, MaxPerPerson: MaxPerPerson, MaxPerServer: MaxPerServer,
	}
	if !ok {
		out.Reason = &reason
	}
	return out, nil
}

// Settings returns Settings › Access › Browser terminal.
func (s *Service) Settings(_ context.Context, _ rpc.Caller, _ rpc.NoParams) (protocol.TerminalSettings, error) {
	return s.loadSettings()
}

// SettingsSet saves them. Running terminals keep going; the new rules
// apply to the next one opened (and the idle limit at the next sweep).
func (s *Service) SettingsSet(_ context.Context, c rpc.Caller, p protocol.TerminalSettings) (protocol.TerminalSettings, error) {
	set, err := validateSettings(p)
	if err != nil {
		return protocol.TerminalSettings{}, err
	}
	err = s.saveSettings(set)
	detail := fmt.Sprintf("enabled=%t admins=%t accounts=%v idle=%dm recording=%t", set.Enabled, set.Admins, set.Accounts, set.IdleMinutes, set.Recording)
	if err != nil {
		detail += ": " + err.Error()
	}
	s.record(audit.Event{Action: "terminal.settings", User: c.User, OK: err == nil, Detail: detail})
	if err != nil {
		return protocol.TerminalSettings{}, err
	}
	return set, nil
}

// ─── Open ───────────────────────────────────────────────────────────

func newID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func newResumeKey() string {
	b := make([]byte, resumeKeyBytes)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func validSize(cols, rows int) bool { return cols >= 2 && cols <= 1000 && rows >= 1 && rows <= 500 }

// Open starts a shell. The RPC layer has already checked the password was
// given in the last 5 minutes (the method is destructive).
func (s *Service) Open(_ context.Context, c rpc.Caller, p protocol.TerminalOpenParams) (protocol.TerminalOpenResult, error) {
	if !validSize(p.Cols, p.Rows) {
		return protocol.TerminalOpenResult{}, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "The terminal size is out of range.")
	}
	if p.Mode != protocol.TerminalModeSelf && p.Mode != protocol.TerminalModeRoot {
		return protocol.TerminalOpenResult{}, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "Unknown terminal mode.")
	}
	set, err := s.loadSettings()
	if err != nil {
		return protocol.TerminalOpenResult{}, err
	}
	if ok, reason := mayUse(set, c.User, c.Role); !ok {
		return protocol.TerminalOpenResult{}, rpc.Errorf(protocol.RpcErrorCodeForbidden, "%s", reason)
	}
	if p.Mode == protocol.TerminalModeRoot && c.Role != protocol.RoleAdmin {
		return protocol.TerminalOpenResult{}, rpc.Errorf(protocol.RpcErrorCodeForbidden, "Only admins can open a root shell. You can use your own terminal.")
	}
	if s.SecondStep != nil {
		if err := s.SecondStep(c.Ticket, c.User, p.TotpCode, p.RemoteIp); err != nil {
			return protocol.TerminalOpenResult{}, err
		}
	}

	name := c.User
	if p.Mode == protocol.TerminalModeRoot {
		name = "root"
	}
	acct, err := s.Lookup(name)
	if err != nil {
		return protocol.TerminalOpenResult{}, rpc.Errorf(protocol.RpcErrorCodeNotFound, "The account %s isn't on this server.", name)
	}
	exists := s.Exists
	if exists == nil {
		exists = executable
	}
	shell, notice, err := pickShell(acct, exists)
	if err != nil {
		return protocol.TerminalOpenResult{}, rpc.Errorf(protocol.RpcErrorCodeConflict, "%s.", err.Error())
	}
	home := p.Home != nil && *p.Home
	dir, dirNotice, err := startDir(acct, p.Dir, home, s.Stat)
	if err != nil {
		return protocol.TerminalOpenResult{}, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%s.", err.Error())
	}
	notice = joinNotice(notice, dirNotice)

	now := s.now()
	t := &terminal{
		id: newID(), user: c.User, ticket: c.Ticket, account: acct, shell: shell, dir: dir, ip: p.RemoteIp,
		root: acct.UID == 0, started: now, ring: newRing(replaySize), cols: p.Cols, rows: p.Rows,
		detachedAt: now, lastInput: now, lastTouch: now, exited: make(chan struct{}), spoke: make(chan struct{}),
	}
	key := newResumeKey()
	t.resumeHash = sha256.Sum256([]byte(key))

	// Reserve the slot before the slow part, so two quick opens can't
	// both squeeze under the cap.
	if err := s.reserve(t); err != nil {
		return protocol.TerminalOpenResult{}, err
	}
	if err := s.start(t, set.Recording); err != nil {
		s.forget(t)
		s.record(audit.Event{Action: "terminal.start", User: c.User, RemoteIP: p.RemoteIp, Detail: s.describe(t) + ": " + err.Error()})
		return protocol.TerminalOpenResult{}, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't start the shell: %v", err)
	}
	s.record(audit.Event{Action: "terminal.start", User: c.User, RemoteIP: p.RemoteIp, OK: true, Detail: s.describe(t)})
	out := protocol.TerminalOpenResult{Terminal: t.info(), ResumeKey: key}
	if notice != "" {
		out.Notice = &notice
	}
	return out, nil
}

func joinNotice(a, b string) string {
	switch {
	case a == "":
		return b
	case b == "":
		return a
	}
	return a + " " + b
}

func (s *Service) describe(t *terminal) string {
	d := fmt.Sprintf("id=%s account=%s root=%t dir=%s", t.id[:12], t.account.Name, t.root, t.dir)
	if t.rec != nil {
		d += " recorded"
	}
	return d
}

func (s *Service) reserve(t *terminal) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.terminals == nil {
		s.terminals = map[string]*terminal{}
	}
	mine := 0
	for _, other := range s.terminals {
		if other.user == t.user {
			mine++
		}
	}
	if len(s.terminals) >= MaxPerServer {
		return rpc.Errorf(protocol.RpcErrorCodeConflict, "%d terminals are already open on this server, the most the panel runs. Close one first.", MaxPerServer)
	}
	if mine >= MaxPerPerson {
		return rpc.Errorf(protocol.RpcErrorCodeConflict, "You already have %d terminals open, the most per person. Close one first, or use tmux for more windows.", MaxPerPerson)
	}
	s.terminals[t.id] = t
	return nil
}

func (s *Service) forget(t *terminal) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.terminals[t.id] == t {
		delete(s.terminals, t.id)
	}
}

// start opens the pty, starts the shell's unit and the output pump.
func (s *Service) start(t *terminal, recording bool) error {
	pt, err := s.OpenPTY()
	if err != nil {
		return fmt.Errorf("open a pseudo-terminal: %w", err)
	}
	if err := pt.Resize(t.cols, t.rows); err != nil {
		pt.Close()
		return err
	}
	if err := pt.GiveTo(t.account.UID); err != nil {
		pt.Close()
		return err
	}
	if recording {
		if w, _, err := openRecording(s.StateDir, t.started, t.account.Name, t.id); err == nil {
			title := t.account.Name + "@" + s.Hostname
			if rec, err := newRecorder(w, t.started, t.cols, t.rows, t.shell, title); err == nil {
				t.rec = rec
			} else {
				_ = w.Close()
			}
		}
	}
	proc, err := s.Launch(Spec{
		Unit: "panel-term-" + t.id[:12], Account: t.account, Shell: t.shell, Dir: t.dir,
		TTY: pt.Name(), Env: shellEnv(t.root), HelperBin: s.HelperBin,
	})
	if err != nil {
		pt.Close()
		if t.rec != nil {
			t.rec.Close()
		}
		return err
	}
	t.mu.Lock()
	t.pty, t.proc, t.ready = pt, proc, true
	t.mu.Unlock()
	go s.pump(t)
	go s.waitExit(t)
	return nil
}

// pump reads the shell's output into the replay buffer, the recording
// and the attached connection. Writing to the connection blocks while the
// browser is behind, and so does the next read: the helper stops reading
// the pty, the shell's writes block, and nothing piles up in memory
// (`yes`, or `cat` on a huge file).
func (s *Service) pump(t *terminal) {
	buf := make([]byte, readChunk)
	for {
		n, err := t.pty.Read(buf)
		if n > 0 {
			t.spokeOnce.Do(func() { close(t.spoke) })
			chunk := buf[:n]
			t.outMu.Lock()
			t.ring.Write(chunk)
			if t.rec != nil {
				t.rec.Output(s.now(), chunk)
			}
			if c := t.current(); c != nil {
				if werr := writeAll(c, chunk); werr != nil {
					s.detach(t, c)
				}
			}
			t.outMu.Unlock()
		}
		if err != nil {
			return
		}
	}
}

// waitExit ends the terminal once its unit has ended.
func (s *Service) waitExit(t *terminal) {
	err := t.proc.Wait()
	time.Sleep(drainAfterExit)
	reason := "the shell exited"
	if err != nil {
		reason = "the shell ended: " + err.Error()
	}
	close(t.exited)
	s.end(t, reason)
}

// ─── Attach ─────────────────────────────────────────────────────────

// owned finds a terminal opened by this panel login. Others read as not
// found, so ids can't be probed.
func (s *Service) owned(c rpc.Caller, id string) (*terminal, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	t, ok := s.terminals[id]
	if ok {
		t.mu.Lock()
		ok = t.ready && !t.ending && t.ticket == c.Ticket && t.user == c.User
		t.mu.Unlock()
	}
	if !ok {
		return nil, rpc.Errorf(protocol.RpcErrorCodeNotFound, "That terminal has ended.")
	}
	return t, nil
}

// Attach connects the caller's connection to a terminal: after the
// answer, the connection carries the kept output, then live output, and
// what is typed. A second attach takes over from the first (whose
// connection is closed), as when a tab reloads.
func (s *Service) Attach(_ context.Context, c rpc.Caller, p protocol.TerminalAttachParams) (rpc.Hijack[protocol.TerminalAttachResult], error) {
	t, err := s.owned(c, p.ID)
	if err != nil {
		return rpc.Hijack[protocol.TerminalAttachResult]{}, err
	}
	given := sha256.Sum256([]byte(p.ResumeKey))
	if subtle.ConstantTimeCompare(given[:], t.resumeHash[:]) != 1 {
		return rpc.Hijack[protocol.TerminalAttachResult]{}, rpc.Errorf(protocol.RpcErrorCodeForbidden, "This browser can't reattach to that terminal. Open a new one.")
	}
	if p.Cols != nil && p.Rows != nil && validSize(*p.Cols, *p.Rows) {
		s.resize(t, *p.Cols, *p.Rows)
	}
	// The replay is fixed here, so replayBytes is exact; output that
	// arrives before the connection is taken over is sent after it.
	t.outMu.Lock()
	replay := t.ring.Bytes()
	mark := t.ring.Total()
	t.outMu.Unlock()
	result := protocol.TerminalAttachResult{Terminal: t.info(), ReplayBytes: len(replay)}
	return rpc.Hijack[protocol.TerminalAttachResult]{
		Result: result,
		Take:   func(conn net.Conn, r *bufio.Reader) { go s.take(t, conn, r, replay, mark) },
	}, nil
}

func (s *Service) take(t *terminal, conn net.Conn, r *bufio.Reader, replay []byte, mark uint64) {
	// Close the old connection first: a pump stuck writing to it holds
	// outMu, and closing is what unblocks it.
	t.mu.Lock()
	old := t.conn
	t.conn = nil
	t.mu.Unlock()
	if old != nil {
		_ = old.Close()
	}
	t.outMu.Lock()
	err := writeAll(conn, replay)
	if err == nil {
		err = writeAll(conn, t.ring.since(mark))
	}
	t.mu.Lock()
	if err != nil || t.ending {
		reason := t.reason
		t.mu.Unlock()
		t.outMu.Unlock()
		if err == nil {
			closingLine(conn, reason)
		}
		_ = conn.Close()
		return
	}
	t.conn = conn
	t.detachedAt = time.Time{}
	t.mu.Unlock()
	t.outMu.Unlock()
	s.input(t, conn, r)
}

// input passes typing to the shell until the connection ends.
func (s *Service) input(t *terminal, conn net.Conn, r *bufio.Reader) {
	buf := make([]byte, readChunk)
	for {
		n, err := r.Read(buf)
		if n > 0 {
			select {
			case <-t.spoke:
			case <-t.exited:
				s.detach(t, conn)
				return
			}
			s.typed(t)
			if _, werr := t.pty.Write(buf[:n]); werr != nil {
				s.detach(t, conn)
				return
			}
		}
		if err != nil {
			s.detach(t, conn)
			return
		}
	}
}

// typed counts input as use, for the idle limit and the panel login.
func (s *Service) typed(t *terminal) {
	now := s.now()
	t.mu.Lock()
	t.lastInput = now
	touch := now.Sub(t.lastTouch) >= touchEvery
	if touch {
		t.lastTouch = now
	}
	t.mu.Unlock()
	if touch && s.TouchTicket != nil {
		s.TouchTicket(t.ticket)
	}
}

func (t *terminal) current() net.Conn {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.conn
}

// detach drops conn if it is still the attached one; the shell keeps
// running for DetachedFor.
func (s *Service) detach(t *terminal, conn net.Conn) {
	t.mu.Lock()
	if t.conn == conn {
		t.conn = nil
		t.detachedAt = s.now()
	}
	t.mu.Unlock()
	_ = conn.Close()
}

// ─── Resize, close, list ────────────────────────────────────────────

// Resize changes the window size; the shell's programs get SIGWINCH.
func (s *Service) Resize(_ context.Context, c rpc.Caller, p protocol.TerminalResizeParams) (rpc.Empty, error) {
	t, err := s.owned(c, p.ID)
	if err != nil {
		return rpc.Empty{}, err
	}
	if !validSize(p.Cols, p.Rows) {
		return rpc.Empty{}, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "The terminal size is out of range.")
	}
	s.resize(t, p.Cols, p.Rows)
	return rpc.Empty{}, nil
}

func (s *Service) resize(t *terminal, cols, rows int) {
	t.mu.Lock()
	same := t.cols == cols && t.rows == rows
	t.cols, t.rows = cols, rows
	t.mu.Unlock()
	if same {
		return
	}
	_ = t.pty.Resize(cols, rows)
	if t.rec != nil {
		t.rec.Resize(s.now(), cols, rows)
	}
}

// Close ends a terminal now.
func (s *Service) Close(_ context.Context, c rpc.Caller, p protocol.TerminalCloseParams) (protocol.TerminalCloseResult, error) {
	t, err := s.owned(c, p.ID)
	if err != nil {
		return protocol.TerminalCloseResult{Closed: false}, nil
	}
	return protocol.TerminalCloseResult{Closed: s.end(t, "closed from the panel")}, nil
}

// List is this login's terminals.
func (s *Service) List(_ context.Context, c rpc.Caller, _ rpc.NoParams) (protocol.TerminalListResult, error) {
	out := []protocol.TerminalInfo{}
	for _, t := range s.snapshot() {
		t.mu.Lock()
		mine := t.ticket == c.Ticket && t.user == c.User && !t.ending && t.ready
		t.mu.Unlock()
		if mine {
			out = append(out, t.info())
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].StartedAt.Before(out[j].StartedAt) })
	return protocol.TerminalListResult{Terminals: out}, nil
}

func (t *terminal) info() protocol.TerminalInfo {
	t.mu.Lock()
	defer t.mu.Unlock()
	info := protocol.TerminalInfo{
		ID: t.id, Account: t.account.Name, Root: t.root, Dir: t.dir, Shell: t.shell,
		Cols: t.cols, Rows: t.rows, StartedAt: t.started.UTC(), Attached: t.conn != nil,
		LastInputAt: t.lastInput.UTC(), Recording: t.rec != nil,
	}
	if t.conn == nil {
		d := t.detachedAt.UTC()
		info.DetachedAt = &d
	}
	return info
}

// ─── Ending ─────────────────────────────────────────────────────────

// end hangs the terminal up: a closing line to the tab, the master closed
// (the kernel sends SIGHUP to the shell's session, as a dropped SSH
// connection does), then SIGKILL to what is left of the session after
// KillGrace. Once the shell has ended, systemd stops the rest of its unit,
// a tmux server or a setsid job included (launch.go says why). It reports
// whether this call ended it.
func (s *Service) end(t *terminal, reason string) bool {
	t.mu.Lock()
	if t.ending {
		t.mu.Unlock()
		return false
	}
	t.ending = true
	t.reason = reason
	conn := t.conn
	t.conn = nil
	t.mu.Unlock()

	if conn != nil {
		closingLine(conn, reason)
		_ = conn.Close()
	}
	fg := 0
	if t.pty != nil {
		if g, err := t.pty.Foreground(); err == nil {
			fg = g
		}
		t.pty.Hangup()
	}
	go s.finish(t, fg)
	return true
}

// closingLine tells the tab why the terminal ended, dimmed, as the last
// bytes of the stream.
func closingLine(conn net.Conn, reason string) {
	_ = conn.SetWriteDeadline(time.Now().Add(noticeWrite))
	_, _ = conn.Write([]byte("\r\n\x1b[2m[Panel: terminal closed: " + reason + "]\x1b[0m\r\n"))
}

// writeAll writes b unless it is empty (an empty write is a no-op on a
// socket, but not on every net.Conn).
func writeAll(conn net.Conn, b []byte) error {
	if len(b) == 0 {
		return nil
	}
	_, err := conn.Write(b)
	return err
}

// finish waits for the shell's unit to end (forcing it after the grace
// period), then frees the terminal and records how long it was open.
func (s *Service) finish(t *terminal, fg int) {
	if t.proc != nil {
		select {
		case <-t.exited:
		case <-time.After(s.grace()):
			t.proc.KillSession(fg)
		}
	}
	if t.pty != nil {
		t.pty.Close()
	}
	if t.rec != nil {
		t.rec.Close()
	}
	s.forget(t)
	d := s.now().Sub(t.started).Round(time.Second)
	s.record(audit.Event{Action: "terminal.end", User: t.user, RemoteIP: t.ip, OK: true,
		Detail: fmt.Sprintf("%s duration=%s: %s", s.describe(t), d, t.reason)})
}

// DefaultHelperBin is where the release keeps the helper.
func DefaultHelperBin(installDir string) string {
	return filepath.Join(installDir, "bin", "panel-helper")
}
