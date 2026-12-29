// Package rpc implements the helper's JSON-RPC server: newline-delimited JSON
// over a stream socket, a fixed method registry, strict decoding, and
// per-call timeouts. Anything not explicitly registered is rejected.
package rpc

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"sync"
	"time"

	"panel/helper/internal/protocol"
)

const (
	// MaxMessageBytes caps a single request line. Larger requests are refused
	// and the connection is closed. 4 MiB because the file explorer sends
	// 1 MiB upload chunks and 1 MB files to save, which base64 or JSON
	// escaping grow past 1 MiB.
	MaxMessageBytes = 4 << 20
	// DefaultCallTimeout bounds each handler call.
	DefaultCallTimeout = 30 * time.Second
	// ReauthWindow is how recently the caller must have typed their password
	// to run a destructive method, so a stolen idle session can't wipe a site.
	ReauthWindow = 5 * time.Minute
)

// Error is returned by handlers to send a typed error code to the caller.
type Error struct {
	Code    protocol.RpcErrorCode
	Message string
}

func (e *Error) Error() string { return fmt.Sprintf("%s: %s", e.Code, e.Message) }

// Errorf builds an *Error.
func Errorf(code protocol.RpcErrorCode, format string, args ...any) *Error {
	return &Error{Code: code, Message: fmt.Sprintf(format, args...)}
}

// Caller describes who is making a call, after the ticket has been checked.
type Caller struct {
	User string
	Role protocol.Role
	// Ticket is the raw ticket the call carried (empty for public calls), so
	// auth.logout can revoke exactly this session.
	Ticket string
	// LastAuthAt is when this session last passed a password check.
	LastAuthAt time.Time
	// SetupOnly marks root's setup-mode session: it may only call methods
	// marked setup, so it can finish server setup and nothing else.
	SetupOnly bool
}

// CallRecord is what the server reports about each non-public call, for the
// audit log.
type CallRecord struct {
	Method string
	Caller Caller
	Err    error
}

// Authorizer turns a ticket into a Caller. It returns an *Error with code
// unauthenticated if the ticket is missing or unknown.
type Authorizer interface {
	Authorize(ctx context.Context, ticket string) (Caller, error)
}

// NoTickets rejects every ticket: a server that only serves public methods.
// Used in tests.
type NoTickets struct{}

// Authorize implements Authorizer.
func (NoTickets) Authorize(context.Context, string) (Caller, error) {
	return Caller{}, Errorf(protocol.RpcErrorCodeUnauthenticated, "not logged in")
}

// NoParams is the params type for methods that take no arguments. The
// schema generator emits no type for an empty object, so this stands in.
type NoParams struct{}

// Empty is the result type for methods that return nothing.
type Empty struct{}

// Hijack is a result that takes the connection over after its answer: the
// browser terminal's stream (terminal.attach) carries raw bytes once the
// JSON-RPC handshake has said which terminal and checked who may see it.
// The server writes Result as the normal answer line, then hands the
// connection to Take and stops serving it. Take owns conn from then on
// (it must close it) and must read through buffered, which may already
// hold bytes the client sent after its request line.
type Hijack[R any] struct {
	Result R
	Take   func(conn net.Conn, buffered *bufio.Reader)
}

// hijacker lets handle find a Hijack whatever its result type.
type hijacker interface {
	hijackResult() any
	hijackTake() func(net.Conn, *bufio.Reader)
}

func (h Hijack[R]) hijackResult() any                         { return h.Result }
func (h Hijack[R]) hijackTake() func(net.Conn, *bufio.Reader) { return h.Take }

type handlerFunc func(ctx context.Context, caller Caller, params json.RawMessage) (any, error)

// Server is the RPC server.
type Server struct {
	handlers    map[string]handlerFunc
	auth        Authorizer
	log         *slog.Logger
	callTimeout time.Duration
	// PeerCheck, if set, runs once per accepted connection before any
	// request is read (for example an SO_PEERCRED uid check).
	PeerCheck func(net.Conn) error
	// OnCall, if set, is told about every admin or destructive call once it
	// finishes, so the helper (not the API) writes the audit trail.
	OnCall func(CallRecord)
	// now is the clock, swappable in tests.
	now func() time.Time

	wg sync.WaitGroup
}

// NewServer creates a server with no handlers.
func NewServer(auth Authorizer, log *slog.Logger) *Server {
	return &Server{handlers: map[string]handlerFunc{}, auth: auth, log: log, callTimeout: DefaultCallTimeout, now: time.Now}
}

// Register adds a typed handler for a method. Params are decoded strictly:
// unknown fields are an error. It panics if the method is not declared in the
// protocol, or is registered twice, because both are programming errors.
func Register[P any, R any](s *Server, method string, h func(ctx context.Context, caller Caller, params P) (R, error)) {
	if _, ok := protocol.Methods[method]; !ok {
		panic("rpc: method not declared in protocol: " + method)
	}
	if _, dup := s.handlers[method]; dup {
		panic("rpc: method registered twice: " + method)
	}
	s.handlers[method] = func(ctx context.Context, caller Caller, raw json.RawMessage) (any, error) {
		var p P
		if err := decodeStrict(raw, &p); err != nil {
			return nil, Errorf(protocol.RpcErrorCodeBadRequest, "invalid params: %v", err)
		}
		return h(ctx, caller, p)
	}
}

// CheckComplete returns an error if any declared method has no handler.
func (s *Server) CheckComplete() error {
	var missing []string
	for m := range protocol.Methods {
		if _, ok := s.handlers[m]; !ok {
			missing = append(missing, m)
		}
	}
	if len(missing) > 0 {
		return fmt.Errorf("rpc: methods declared but not implemented: %v", missing)
	}
	return nil
}

// Serve accepts connections until the listener is closed or ctx is done.
func (s *Server) Serve(ctx context.Context, ln net.Listener) error {
	go func() {
		<-ctx.Done()
		_ = ln.Close()
	}()
	for {
		conn, err := ln.Accept()
		if err != nil {
			if ctx.Err() != nil || errors.Is(err, net.ErrClosed) {
				s.wg.Wait()
				return nil
			}
			return err
		}
		s.wg.Add(1)
		go func() {
			defer s.wg.Done()
			s.ServeConn(ctx, conn)
		}()
	}
}

// ServeConn handles requests on one connection, one at a time, until EOF
// or until a handler takes the connection over (Hijack).
func (s *Server) ServeConn(ctx context.Context, conn net.Conn) {
	taken := false
	defer func() {
		if !taken {
			_ = conn.Close()
		}
	}()
	if s.PeerCheck != nil {
		if err := s.PeerCheck(conn); err != nil {
			s.log.Warn("rejected peer", "err", err)
			return
		}
	}
	r := bufio.NewReaderSize(conn, 64*1024)
	enc := json.NewEncoder(conn)
	for {
		line, err := readLine(r, MaxMessageBytes)
		if err != nil {
			if !errors.Is(err, io.EOF) {
				s.log.Warn("closing connection", "err", err)
				_ = enc.Encode(errorResponse("", Errorf(protocol.RpcErrorCodeBadRequest, "%v", err)))
			}
			return
		}
		if len(bytes.TrimSpace(line)) == 0 {
			continue
		}
		resp := s.handle(ctx, line)
		var take func(net.Conn, *bufio.Reader)
		if h, ok := resp.Result.(hijacker); ok {
			resp.Result = h.hijackResult()
			take = h.hijackTake()
		}
		if err := enc.Encode(resp); err != nil {
			s.log.Warn("write failed", "err", err)
			return
		}
		if take != nil {
			taken = true
			take(conn, r)
			return
		}
	}
}

// request is the wire envelope. Params stay raw until the handler decodes
// them into their own type.
type request struct {
	ID     string          `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
	Ticket string          `json:"ticket,omitempty"`
}

type response struct {
	ID     string             `json:"id"`
	Result any                `json:"result,omitempty"`
	Error  *protocol.RpcError `json:"error,omitempty"`
}

func (s *Server) handle(ctx context.Context, line []byte) response {
	var req request
	if err := decodeStrict(line, &req); err != nil {
		return errorResponse("", Errorf(protocol.RpcErrorCodeBadRequest, "invalid request: %v", err))
	}
	if req.ID == "" || len(req.ID) > 64 {
		return errorResponse("", Errorf(protocol.RpcErrorCodeBadRequest, "id must be 1-64 characters"))
	}
	meta, declared := protocol.Methods[req.Method]
	h, implemented := s.handlers[req.Method]
	if !declared || !implemented {
		return errorResponse(req.ID, Errorf(protocol.RpcErrorCodeUnknownMethod, "unknown method"))
	}
	if len(req.Params) == 0 || string(req.Params) == "null" {
		return errorResponse(req.ID, Errorf(protocol.RpcErrorCodeBadRequest, "params is required"))
	}

	caller := Caller{Role: protocol.RolePublic}
	if meta.Role != protocol.RolePublic {
		c, err := s.auth.Authorize(ctx, req.Ticket)
		if err != nil {
			return errorResponse(req.ID, err)
		}
		if !roleAllows(c.Role, meta.Role) {
			return errorResponse(req.ID, Errorf(protocol.RpcErrorCodeForbidden, "requires role %s", meta.Role))
		}
		if c.SetupOnly && !meta.Setup {
			return errorResponse(req.ID, Errorf(protocol.RpcErrorCodeForbidden,
				"Finish server setup first: create an admin user, then log in as that user."))
		}
		if meta.Destructive && s.now().Sub(c.LastAuthAt) > ReauthWindow {
			return errorResponse(req.ID, Errorf(protocol.RpcErrorCodeReauthRequired, "confirm your password to continue"))
		}
		caller = c
	}

	callCtx, cancel := context.WithTimeout(ctx, s.callTimeout)
	defer cancel()
	start := time.Now()
	result, err := h(callCtx, caller, req.Params)
	s.log.Debug("rpc call", "method", req.Method, "user", caller.User, "ms", time.Since(start).Milliseconds(), "ok", err == nil)
	if err != nil {
		s.record(req.Method, meta, caller, err)
		if errors.Is(callCtx.Err(), context.DeadlineExceeded) {
			return errorResponse(req.ID, Errorf(protocol.RpcErrorCodeTimeout, "call timed out"))
		}
		return errorResponse(req.ID, err)
	}
	s.record(req.Method, meta, caller, nil)
	return response{ID: req.ID, Result: result}
}

func (s *Server) record(method string, meta protocol.MethodMeta, caller Caller, err error) {
	if s.OnCall != nil && (meta.Role == protocol.RoleAdmin || meta.Destructive) {
		s.OnCall(CallRecord{Method: method, Caller: caller, Err: err})
	}
}

func roleAllows(have, need protocol.Role) bool {
	rank := map[protocol.Role]int{protocol.RolePublic: 0, protocol.RoleViewer: 1, protocol.RoleAdmin: 2}
	h, ok1 := rank[have]
	n, ok2 := rank[need]
	return ok1 && ok2 && h >= n
}

func errorResponse(id string, err error) response {
	var rpcErr *Error
	if errors.As(err, &rpcErr) {
		return response{ID: id, Error: &protocol.RpcError{Code: rpcErr.Code, Message: rpcErr.Message}}
	}
	// Never leak internal error text to the caller.
	return response{ID: id, Error: &protocol.RpcError{Code: protocol.RpcErrorCodeInternal, Message: "internal error"}}
}

func decodeStrict(data []byte, v any) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return err
	}
	if dec.More() {
		return errors.New("trailing data")
	}
	return nil
}

var errTooLong = errors.New("message too large")

// readLine reads up to and including '\n', refusing lines over max bytes.
func readLine(r *bufio.Reader, max int) ([]byte, error) {
	var buf []byte
	for {
		chunk, err := r.ReadSlice('\n')
		buf = append(buf, chunk...)
		if len(buf) > max {
			return nil, errTooLong
		}
		if err == nil {
			return buf, nil
		}
		if errors.Is(err, bufio.ErrBufferFull) {
			continue
		}
		if errors.Is(err, io.EOF) && len(buf) > 0 {
			return buf, nil
		}
		return nil, err
	}
}
