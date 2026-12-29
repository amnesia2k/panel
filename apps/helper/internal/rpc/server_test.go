package rpc

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"strings"
	"testing"
	"time"

	"panel/helper/internal/protocol"
)

type pingParams struct{}

type fakeAuth struct{ role protocol.Role }

func (f fakeAuth) Authorize(_ context.Context, ticket string) (Caller, error) {
	if ticket != "good" {
		return Caller{}, Errorf(protocol.RpcErrorCodeUnauthenticated, "not logged in")
	}
	return Caller{User: "alice", Role: f.role}, nil
}

func newTestServer(auth Authorizer) *Server {
	s := NewServer(auth, slog.New(slog.NewTextHandler(io.Discard, nil)))
	Register(s, protocol.MethodSystemPing, func(context.Context, Caller, pingParams) (protocol.SystemPingResult, error) {
		return protocol.SystemPingResult{Version: "test"}, nil
	})
	Register(s, protocol.MethodSystemInfo, func(_ context.Context, c Caller, _ pingParams) (protocol.SystemInfoResult, error) {
		return protocol.SystemInfoResult{Hostname: c.User}, nil
	})
	return s
}

// call sends raw lines over an in-memory connection and returns one decoded
// response per line.
func call(t *testing.T, s *Server, lines ...string) []response {
	t.Helper()
	client, server := net.Pipe()
	done := make(chan struct{})
	go func() {
		s.ServeConn(context.Background(), server)
		close(done)
	}()
	r := bufio.NewReader(client)
	var out []response
	for _, l := range lines {
		if _, err := client.Write([]byte(l + "\n")); err != nil {
			t.Fatal(err)
		}
		line, err := r.ReadBytes('\n')
		if err != nil {
			t.Fatalf("read response: %v", err)
		}
		var resp response
		if err := json.Unmarshal(line, &resp); err != nil {
			t.Fatalf("decode %q: %v", line, err)
		}
		out = append(out, resp)
	}
	client.Close()
	<-done
	return out
}

func errCode(r response) protocol.RpcErrorCode {
	if r.Error == nil {
		return ""
	}
	return r.Error.Code
}

func TestPublicMethodNeedsNoTicket(t *testing.T) {
	resp := call(t, newTestServer(NoTickets{}), `{"id":"1","method":"system.ping","params":{}}`)[0]
	if resp.Error != nil || resp.ID != "1" {
		t.Fatalf("unexpected response: %+v", resp)
	}
}

func TestRejections(t *testing.T) {
	cases := []struct {
		name string
		line string
		want protocol.RpcErrorCode
	}{
		{"unknown method", `{"id":"1","method":"system.rm_rf","params":{}}`, protocol.RpcErrorCodeUnknownMethod},
		{"unknown envelope field", `{"id":"1","method":"system.ping","params":{},"sudo":true}`, protocol.RpcErrorCodeBadRequest},
		{"unknown param field", `{"id":"1","method":"system.ping","params":{"cmd":"x"}}`, protocol.RpcErrorCodeBadRequest},
		{"missing params", `{"id":"1","method":"system.ping"}`, protocol.RpcErrorCodeBadRequest},
		{"missing id", `{"method":"system.ping","params":{}}`, protocol.RpcErrorCodeBadRequest},
		{"not json", `rm -rf /`, protocol.RpcErrorCodeBadRequest},
		{"trailing data", `{"id":"1","method":"system.ping","params":{}} {}`, protocol.RpcErrorCodeBadRequest},
		{"no ticket", `{"id":"1","method":"system.info","params":{}}`, protocol.RpcErrorCodeUnauthenticated},
		{"bad ticket", `{"id":"1","method":"system.info","params":{},"ticket":"bad"}`, protocol.RpcErrorCodeUnauthenticated},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			resp := call(t, newTestServer(fakeAuth{role: protocol.RoleViewer}), tc.line)[0]
			if got := errCode(resp); got != tc.want {
				t.Fatalf("got %q, want %q (%+v)", got, tc.want, resp)
			}
		})
	}
}

func TestTicketGivesCaller(t *testing.T) {
	resp := call(t, newTestServer(fakeAuth{role: protocol.RoleViewer}), `{"id":"7","method":"system.info","params":{},"ticket":"good"}`)[0]
	if resp.Error != nil {
		t.Fatalf("unexpected error: %+v", resp.Error)
	}
	b, _ := json.Marshal(resp.Result)
	if !strings.Contains(string(b), `"hostname":"alice"`) {
		t.Fatalf("caller not passed to handler: %s", b)
	}
}

func TestSeveralRequestsOnOneConnection(t *testing.T) {
	resps := call(t, newTestServer(NoTickets{}),
		`{"id":"a","method":"system.ping","params":{}}`,
		`{"id":"b","method":"nope","params":{}}`,
		`{"id":"c","method":"system.ping","params":{}}`,
	)
	if resps[0].ID != "a" || resps[1].ID != "b" || resps[2].ID != "c" || resps[2].Error != nil {
		t.Fatalf("unexpected responses: %+v", resps)
	}
}

func TestOversizedMessageClosesConnection(t *testing.T) {
	big := `{"id":"1","method":"system.ping","params":{"x":"` + strings.Repeat("a", MaxMessageBytes) + `"}}`
	resp := call(t, newTestServer(NoTickets{}), big)[0]
	if errCode(resp) != protocol.RpcErrorCodeBadRequest {
		t.Fatalf("got %+v", resp)
	}
}

func TestRoleAllows(t *testing.T) {
	if roleAllows(protocol.RoleViewer, protocol.RoleAdmin) {
		t.Fatal("viewer must not satisfy admin")
	}
	if !roleAllows(protocol.RoleAdmin, protocol.RoleViewer) {
		t.Fatal("admin must satisfy viewer")
	}
	if roleAllows("root", protocol.RolePublic) {
		t.Fatal("unknown role must be rejected")
	}
}

func TestInternalErrorsAreHidden(t *testing.T) {
	r := errorResponse("1", io.ErrUnexpectedEOF)
	if r.Error.Code != protocol.RpcErrorCodeInternal || r.Error.Message != "internal error" {
		t.Fatalf("leaked error: %+v", r.Error)
	}
}

func FuzzHandle(f *testing.F) {
	f.Add([]byte(`{"id":"1","method":"system.ping","params":{}}`))
	f.Add([]byte(`{"id":"1","method":"system.info","params":{},"ticket":"good"}`))
	f.Add([]byte(`{`))
	s := newTestServer(fakeAuth{role: protocol.RoleViewer})
	f.Fuzz(func(t *testing.T, line []byte) {
		resp := s.handle(context.Background(), line)
		if resp.Error == nil && resp.Result == nil {
			t.Fatalf("response has neither result nor error for %q", line)
		}
	})
}

func TestDestructiveNeedsRecentReauth(t *testing.T) {
	const method = "test.destroy"
	protocol.Methods[method] = protocol.MethodMeta{Role: protocol.RoleAdmin, Destructive: true}
	t.Cleanup(func() { delete(protocol.Methods, method) })

	now := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	auth := lastAuthAuth{at: now.Add(-ReauthWindow - time.Second)}
	s := NewServer(&auth, slog.New(slog.NewTextHandler(io.Discard, nil)))
	s.now = func() time.Time { return now }
	var records []CallRecord
	s.OnCall = func(r CallRecord) { records = append(records, r) }
	Register(s, method, func(context.Context, Caller, NoParams) (Empty, error) { return Empty{}, nil })

	req := `{"id":"1","method":"test.destroy","params":{},"ticket":"good"}`
	if resp := call(t, s, req)[0]; resp.Error == nil || resp.Error.Code != protocol.RpcErrorCodeReauthRequired {
		t.Fatalf("stale auth: want reauth_required, got %+v", resp)
	}
	auth.at = now.Add(-time.Minute)
	if resp := call(t, s, req)[0]; resp.Error != nil {
		t.Fatalf("fresh auth: %+v", resp.Error)
	}
	if len(records) != 1 || records[0].Method != method || records[0].Caller.User != "alice" {
		t.Fatalf("audit hook: %+v", records)
	}
}

type lastAuthAuth struct{ at time.Time }

func (a *lastAuthAuth) Authorize(_ context.Context, ticket string) (Caller, error) {
	if ticket != "good" {
		return Caller{}, Errorf(protocol.RpcErrorCodeUnauthenticated, "not logged in")
	}
	return Caller{User: "alice", Role: protocol.RoleAdmin, LastAuthAt: a.at}, nil
}

type setupAuth struct{}

func (setupAuth) Authorize(_ context.Context, ticket string) (Caller, error) {
	return Caller{User: "root", Role: protocol.RoleAdmin, SetupOnly: true, LastAuthAt: time.Now()}, nil
}

func TestSetupOnlySessionIsLimitedToSetupMethods(t *testing.T) {
	const blocked, allowed = "test.not-setup", "test.setup"
	protocol.Methods[blocked] = protocol.MethodMeta{Role: protocol.RoleViewer}
	protocol.Methods[allowed] = protocol.MethodMeta{Role: protocol.RoleViewer, Setup: true}
	t.Cleanup(func() { delete(protocol.Methods, blocked); delete(protocol.Methods, allowed) })

	s := NewServer(setupAuth{}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	handler := func(context.Context, Caller, NoParams) (Empty, error) { return Empty{}, nil }
	Register(s, blocked, handler)
	Register(s, allowed, handler)

	resps := call(t, s,
		`{"id":"1","method":"test.not-setup","params":{},"ticket":"x"}`,
		`{"id":"2","method":"test.setup","params":{},"ticket":"x"}`)
	if errCode(resps[0]) != protocol.RpcErrorCodeForbidden {
		t.Fatalf("non-setup method: %+v", resps[0])
	}
	if resps[1].Error != nil {
		t.Fatalf("setup method: %+v", resps[1].Error)
	}
}

// A Hijack answer is written as a normal line, then the connection carries
// whatever the handler wants, starting with bytes the client sent right
// after its request (already in the server's read buffer).
func TestHijackTakesTheConnectionAfterTheAnswer(t *testing.T) {
	s := NewServer(fakeAuth{role: protocol.RoleViewer}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	Register(s, protocol.MethodSystemPing, func(context.Context, Caller, pingParams) (Hijack[protocol.SystemPingResult], error) {
		return Hijack[protocol.SystemPingResult]{
			Result: protocol.SystemPingResult{Version: "raw"},
			Take: func(conn net.Conn, buffered *bufio.Reader) {
				go func() {
					defer conn.Close()
					b := make([]byte, 5)
					if _, err := io.ReadFull(buffered, b); err != nil {
						return
					}
					_, _ = conn.Write([]byte("echo:" + string(b)))
				}()
			},
		}, nil
	})
	client, server := net.Pipe()
	done := make(chan struct{})
	go func() {
		s.ServeConn(context.Background(), server)
		close(done)
	}()
	go func() {
		_, _ = client.Write([]byte(`{"id":"1","method":"system.ping","params":{}}` + "\nhello"))
	}()
	r := bufio.NewReader(client)
	line, err := r.ReadBytes('\n')
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(line), `"version":"raw"`) {
		t.Fatalf("answer: %s", line)
	}
	<-done // ServeConn returned without closing the connection
	rest, err := io.ReadAll(r)
	if err != nil {
		t.Fatal(err)
	}
	if string(rest) != "echo:hello" {
		t.Fatalf("raw part: %q", rest)
	}
}
