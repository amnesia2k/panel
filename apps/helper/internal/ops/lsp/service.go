// Package lsp runs a project's own language servers for the code editor:
// TypeScript (through typescript-language-server, using the project's own
// typescript package) and ESLint (the project's own eslint, through a small
// server the panel ships). Each runs as the folder's owner in its own
// systemd unit with a memory cap, starts when the editor opens and stops
// when the editor goes away or nobody has typed for a while.
//
// The helper's RPC is request and answer, so the stream is carried as
// lsp.send (editor to server) and lsp.receive (a long poll, server to
// editor). The API bridges those to the browser.
package lsp

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"strings"
	"sync"
	"time"

	"panel/helper/internal/audit"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

const (
	// DefaultIdleAfter stops a server nobody has typed into for this long.
	// It holds hundreds of MB; starting again takes a few seconds.
	DefaultIdleAfter = 20 * time.Minute
	// DefaultGoneAfter stops a server whose editor stopped asking for
	// messages (tab closed, laptop asleep). The API polls continuously
	// while the editor is open, so a minute of silence means it is gone.
	DefaultGoneAfter = time.Minute
	// DefaultMaxRunning bounds the servers on one machine: each can use
	// up to 1.5 GB, and the panel must never be what runs a server out of
	// memory.
	DefaultMaxRunning = 6
	// DefaultMaxPerUser leaves room for others: one folder's pair, plus a
	// second folder.
	DefaultMaxPerUser = 4
	// sweepEvery is how often idle and abandoned servers are looked for.
	sweepEvery = 15 * time.Second
	// maxPending bounds messages the editor hasn't collected. A server
	// that talks faster than the editor reads is stopped, not buffered
	// without end.
	maxPending = 16 << 20
	// maxBatch bounds one lsp.receive answer, under the API's line limits.
	maxBatch = 4 << 20
	// stderrTail keeps the end of a server's errors, to say why it stopped.
	stderrTail = 2048
)

// Folder is what start needs to know about an app's folder.
type Folder struct {
	Owner string
	UID   uint32
	GID   uint32
	Home  string
	// NodeModules, TypeScript and ESLint say what the project installed:
	// node_modules/, node_modules/typescript and node_modules/eslint.
	NodeModules bool
	TypeScript  bool
	ESLint      bool
}

// Inspector checks dir is a folder the panel shows (an *rpc.Error when it
// isn't) and reads its owner and what it installed.
type Inspector func(ctx context.Context, dir string) (Folder, error)

// Service runs the servers.
type Service struct {
	Inspect Inspector
	Launch  Launcher
	// InstallDir is the panel's current release, which carries Node and
	// the servers (/opt/panel/current).
	InstallDir string
	// Exists reports whether a file is there; nil means os.Stat.
	Exists func(path string) bool
	Audit  func(audit.Event)
	Now    func() time.Time
	// NewID names a server; nil means 16 random bytes in hex.
	NewID func() string

	IdleAfter  time.Duration
	GoneAfter  time.Duration
	MaxRunning int
	MaxPerUser int

	mu       sync.Mutex
	sessions map[string]*session
}

// session is one running (or recently stopped) server.
type session struct {
	id, user, dir, server string
	proc                  *Process
	writeMu               sync.Mutex
	clock                 func() time.Time

	mu sync.Mutex
	// out holds messages not yet acknowledged; out[0] is number base+1.
	out     []string
	base    int
	pending int
	wake    chan struct{}
	running bool
	reason  string
	stopped time.Time
	// lastSent is the editor's last message (typing), lastPoll its last
	// lsp.receive; polling counts receives waiting right now.
	lastSent time.Time
	lastPoll time.Time
	polling  int
	stderr   []byte
}

// Register adds the lsp.* methods.
func (s *Service) Register(srv *rpc.Server) {
	rpc.Register(srv, protocol.MethodLspStart, s.Start)
	rpc.Register(srv, protocol.MethodLspSend, s.Send)
	rpc.Register(srv, protocol.MethodLspReceive, s.Receive)
	rpc.Register(srv, protocol.MethodLspStop, s.Stop)
}

// Run stops idle and abandoned servers until ctx ends, then stops them all.
func (s *Service) Run(ctx context.Context) {
	t := time.NewTicker(sweepEvery)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			s.stopAll("The panel's helper restarted.")
			return
		case <-t.C:
			s.Sweep()
		}
	}
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

func (s *Service) exists(p string) bool {
	if s.Exists != nil {
		return s.Exists(p)
	}
	_, err := os.Stat(p)
	return err == nil
}

func (s *Service) newID() string {
	if s.NewID != nil {
		return s.NewID()
	}
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func orDefault[T int | time.Duration](v, d T) T {
	if v > 0 {
		return v
	}
	return d
}

// nodePath and scriptPath are where the release keeps Node and the servers
// (installer/release/Dockerfile).
func (s *Service) nodePath() string { return s.InstallDir + "/runtime/node/bin/node" }

func (s *Service) serverArgv(server string) []string {
	base := s.InstallDir + "/api/packages/language-servers"
	switch server {
	case "typescript":
		return []string{s.nodePath(), base + "/node_modules/typescript-language-server/lib/cli.mjs", "--stdio"}
	case "eslint":
		return []string{s.nodePath(), base + "/eslint-server.cjs", "--stdio"}
	}
	return nil
}

func off(reason string) protocol.LspStartResult {
	return protocol.LspStartResult{Running: false, Reason: &reason}
}

// Start runs one server for a folder. Not running is an answer, not an
// error, so the editor can say why (no node_modules, too many running).
func (s *Service) Start(ctx context.Context, c rpc.Caller, p protocol.LspStartParams) (protocol.LspStartResult, error) {
	server := string(p.Server)
	argv := s.serverArgv(server)
	if argv == nil {
		return protocol.LspStartResult{}, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "Unknown language server %q.", server)
	}
	dir := path.Clean(p.Dir)
	folder, err := s.Inspect(ctx, dir)
	if err != nil {
		return protocol.LspStartResult{}, err
	}
	if reason := folderProblem(folder, server); reason != "" {
		return off(reason), nil
	}
	for _, f := range argv[:2] {
		if !s.exists(f) {
			return off("This build of the panel doesn't include the language servers (a development build, or a damaged release). The editor's own checks still work."), nil
		}
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if s.sessions == nil {
		s.sessions = map[string]*session{}
	}
	// One server of each kind per folder and person: a second tab takes
	// over from the first rather than starting another copy.
	for _, other := range s.sessions {
		if other.user == c.User && other.dir == dir && other.server == server && other.isRunning() {
			s.stopLocked(other, "The folder was opened in another tab, which uses its own language server.")
		}
	}
	running, mine := 0, 0
	for _, other := range s.sessions {
		if other.isRunning() {
			running++
			if other.user == c.User {
				mine++
			}
		}
	}
	if max := orDefault(s.MaxRunning, DefaultMaxRunning); running >= max {
		return off(fmt.Sprintf("%d language servers are already running on this server, the most the panel starts. Close the editor in another tab, or wait for an idle one to stop.", max)), nil
	}
	if max := orDefault(s.MaxPerUser, DefaultMaxPerUser); mine >= max {
		return off(fmt.Sprintf("You already have %d language servers running, the most per person. Close the editor in another tab first.", max)), nil
	}

	id := s.newID()
	proc, err := s.Launch(Spec{
		Unit:      "panel-lsp-" + id[:12],
		UID:       folder.UID,
		GID:       folder.GID,
		User:      folder.Owner,
		Home:      folder.Home,
		Dir:       dir,
		Argv:      argv,
		MemoryMax: memoryMax[server],
	})
	s.record(c, dir, server, err)
	if err != nil {
		return protocol.LspStartResult{}, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't start the language server: %v", err)
	}
	now := s.now()
	sess := &session{id: id, user: c.User, dir: dir, server: server, proc: proc, clock: s.now, running: true, wake: make(chan struct{}), lastSent: now, lastPoll: now}
	s.sessions[id] = sess
	go sess.pump()
	if proc.Err != nil {
		go sess.collectStderr()
	}
	return protocol.LspStartResult{ID: &id, Running: true}, nil
}

// folderProblem says why a server can't run for this folder, or "".
func folderProblem(f Folder, server string) string {
	switch {
	case f.UID == 0:
		return "This folder belongs to root, and the panel never runs a project's code as root. Give it to the account the app runs as (sudo chown -R <user>: <folder>) to turn the language server on."
	case !f.NodeModules:
		return "This folder has no node_modules, so there is no project TypeScript or ESLint to run. Install the app's dependencies (bun install, npm ci) to turn it on."
	case server == "typescript" && !f.TypeScript:
		return "node_modules has no typescript package, so there is no project TypeScript to run. The editor's own checks still work."
	case server == "eslint" && !f.ESLint:
		return "node_modules has no eslint package, so the project doesn't lint with ESLint."
	}
	return ""
}

func (s *Service) record(c rpc.Caller, dir, server string, err error) {
	if s.Audit == nil {
		return
	}
	e := audit.Event{Action: "lsp.start", User: c.User, OK: err == nil, Detail: server + " " + dir}
	if err != nil {
		e.Detail += ": " + err.Error()
	}
	s.Audit(e)
}

// owned finds a caller's session. Someone else's reads as not found, so ids
// can't be probed.
func (s *Service) owned(c rpc.Caller, id string) (*session, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	sess, ok := s.sessions[id]
	if !ok || sess.user != c.User {
		return nil, rpc.Errorf(protocol.RpcErrorCodeNotFound, "That language server isn't running (it may have stopped).")
	}
	return sess, nil
}

// Send passes the editor's messages to the server, after checking each.
func (s *Service) Send(ctx context.Context, c rpc.Caller, p protocol.LspSendParams) (protocol.LspSendResult, error) {
	sess, err := s.owned(c, p.ID)
	if err != nil {
		return protocol.LspSendResult{}, err
	}
	bodies := make([][]byte, 0, len(p.Messages))
	for i, raw := range p.Messages {
		body, err := clientMessage(raw, sess.dir, sess.server)
		if err != nil {
			return protocol.LspSendResult{}, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "Message %d: %v.", i+1, err)
		}
		bodies = append(bodies, body)
	}
	if running, reason := sess.state(); !running {
		return protocol.LspSendResult{}, rpc.Errorf(protocol.RpcErrorCodeConflict, "The language server has stopped: %s", reason)
	}
	// A server that stops reading would block the write (and this call)
	// for good, so the write runs on its own and the call gives up with
	// the RPC deadline; stopping the server closes its stdin, which ends
	// the stuck write.
	written := make(chan error, 1)
	go func() {
		sess.writeMu.Lock()
		defer sess.writeMu.Unlock()
		for _, body := range bodies {
			if err := writeFrame(sess.proc.In, body); err != nil {
				written <- err
				return
			}
		}
		written <- nil
	}()
	select {
	case err := <-written:
		if err != nil {
			return protocol.LspSendResult{}, rpc.Errorf(protocol.RpcErrorCodeConflict, "The language server has stopped.")
		}
	case <-ctx.Done():
		s.mu.Lock()
		s.stopLocked(sess, "The language server stopped reading what the editor sent, so it was stopped.")
		s.mu.Unlock()
		return protocol.LspSendResult{}, rpc.Errorf(protocol.RpcErrorCodeConflict, "The language server stopped responding.")
	}
	sess.mu.Lock()
	sess.lastSent = s.now()
	sess.mu.Unlock()
	return protocol.LspSendResult{Accepted: len(bodies)}, nil
}

// Receive answers with the server's messages after p.After, waiting up to
// p.WaitMs for one to arrive. Messages up to p.After are dropped: the API
// has them.
func (s *Service) Receive(ctx context.Context, c rpc.Caller, p protocol.LspReceiveParams) (protocol.LspReceiveResult, error) {
	sess, err := s.owned(c, p.ID)
	if err != nil {
		return protocol.LspReceiveResult{}, err
	}
	sess.mu.Lock()
	sess.polling++
	sess.lastPoll = s.now()
	sess.mu.Unlock()
	defer func() {
		sess.mu.Lock()
		sess.polling--
		sess.lastPoll = s.now()
		sess.mu.Unlock()
	}()

	deadline := time.NewTimer(time.Duration(p.WaitMs) * time.Millisecond)
	defer deadline.Stop()
	for {
		sess.mu.Lock()
		if p.After > sess.base+len(sess.out) {
			sess.mu.Unlock()
			return protocol.LspReceiveResult{}, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "after is past the last message.")
		}
		sess.ackLocked(p.After)
		if len(sess.out) > 0 || !sess.running || p.WaitMs == 0 {
			out := sess.batchLocked()
			sess.mu.Unlock()
			return out, nil
		}
		wake := sess.wake
		sess.mu.Unlock()
		select {
		case <-wake:
		case <-deadline.C:
			p.WaitMs = 0
		case <-ctx.Done():
			p.WaitMs = 0
		}
	}
}

// Stop ends the caller's server.
func (s *Service) Stop(_ context.Context, c rpc.Caller, p protocol.LspStopParams) (protocol.LspStopResult, error) {
	sess, err := s.owned(c, p.ID)
	if err != nil {
		return protocol.LspStopResult{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if !sess.isRunning() {
		return protocol.LspStopResult{Stopped: false}, nil
	}
	s.stopLocked(sess, "The editor was closed.")
	return protocol.LspStopResult{Stopped: true}, nil
}

// Sweep stops servers nobody is using and forgets long-stopped ones.
func (s *Service) Sweep() {
	now := s.now()
	idle := orDefault(s.IdleAfter, DefaultIdleAfter)
	gone := orDefault(s.GoneAfter, DefaultGoneAfter)
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, sess := range s.sessions {
		sess.mu.Lock()
		running, polling, lastPoll, lastSent, stopped := sess.running, sess.polling, sess.lastPoll, sess.lastSent, sess.stopped
		sess.mu.Unlock()
		switch {
		case !running && now.Sub(stopped) > gone:
			delete(s.sessions, id)
		case running && polling == 0 && now.Sub(lastPoll) > gone:
			s.stopLocked(sess, "The editor was closed.")
		case running && now.Sub(lastSent) > idle:
			s.stopLocked(sess, fmt.Sprintf("Stopped after %d minutes without edits, to free its memory. Turn it on again from the editor.", int(idle.Minutes())))
		}
	}
}

func (s *Service) stopAll(reason string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, sess := range s.sessions {
		if sess.isRunning() {
			s.stopLocked(sess, reason)
		}
	}
}

// stopLocked ends a server; s.mu is held.
func (s *Service) stopLocked(sess *session, reason string) {
	sess.finish(reason, s.now())
	sess.proc.Stop()
}

func (sess *session) isRunning() bool {
	sess.mu.Lock()
	defer sess.mu.Unlock()
	return sess.running
}

func (sess *session) state() (bool, string) {
	sess.mu.Lock()
	defer sess.mu.Unlock()
	return sess.running, sess.reason
}

// finish marks the session stopped (once) and wakes any waiting receive.
func (sess *session) finish(reason string, at time.Time) {
	sess.mu.Lock()
	defer sess.mu.Unlock()
	if !sess.running {
		return
	}
	sess.running = false
	sess.reason = reason
	sess.stopped = at
	sess.wakeLocked()
}

func (sess *session) wakeLocked() {
	close(sess.wake)
	sess.wake = make(chan struct{})
}

// ackLocked drops messages up to number after.
func (sess *session) ackLocked(after int) {
	drop := after - sess.base
	if drop <= 0 {
		return
	}
	for _, m := range sess.out[:drop] {
		sess.pending -= len(m)
	}
	sess.out = append([]string(nil), sess.out[drop:]...)
	sess.base = after
}

// batchLocked answers with as many waiting messages as fit in one reply.
// They stay queued until the next receive acknowledges them.
func (sess *session) batchLocked() protocol.LspReceiveResult {
	size, n := 0, 0
	for n < len(sess.out) && (n == 0 || size+len(sess.out[n]) <= maxBatch) {
		size += len(sess.out[n])
		n++
	}
	out := protocol.LspReceiveResult{Messages: append([]string{}, sess.out[:n]...), Next: sess.base + n, Running: sess.running || n < len(sess.out)}
	if !out.Running && sess.reason != "" {
		reason := sess.reason
		out.Reason = &reason
	}
	return out
}

// pump reads the server's messages until it exits.
func (sess *session) pump() {
	r := bufio.NewReaderSize(sess.proc.Out, 64<<10)
	for {
		body, err := readFrame(r)
		if err != nil {
			sess.exited(err)
			return
		}
		sess.mu.Lock()
		sess.out = append(sess.out, string(body))
		sess.pending += len(body)
		over := sess.pending > maxPending
		sess.wakeLocked()
		sess.mu.Unlock()
		if over {
			sess.finish("The editor stopped collecting the language server's messages, so it was stopped.", sess.clock())
			sess.proc.Stop()
			_, _ = io.Copy(io.Discard, r)
			sess.exited(nil)
			return
		}
	}
}

// exited records why the server's output ended and reaps the process.
func (sess *session) exited(err error) {
	if sess.proc.Wait != nil {
		_ = sess.proc.Wait()
	}
	reason := "The language server stopped."
	if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, os.ErrClosed) {
		reason = fmt.Sprintf("The language server sent something that isn't LSP (%v), so it was stopped.", err)
	}
	sess.mu.Lock()
	if tail := lastLine(sess.stderr); tail != "" {
		reason += " Its last error: " + tail
	}
	sess.mu.Unlock()
	sess.finish(reason+" It may have run out of memory (the limit is "+memoryMax[sess.server]+"B).", sess.clock())
	sess.proc.Stop()
}

func (sess *session) collectStderr() {
	buf := make([]byte, 4096)
	for {
		n, err := sess.proc.Err.Read(buf)
		if n > 0 {
			sess.mu.Lock()
			sess.stderr = append(sess.stderr, buf[:n]...)
			if len(sess.stderr) > stderrTail {
				sess.stderr = append([]byte(nil), sess.stderr[len(sess.stderr)-stderrTail:]...)
			}
			sess.mu.Unlock()
		}
		if err != nil {
			return
		}
	}
}

func lastLine(b []byte) string {
	lines := strings.Split(strings.TrimSpace(string(b)), "\n")
	return strings.TrimSpace(lines[len(lines)-1])
}
