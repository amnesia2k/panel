package auth

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"testing"
	"time"

	"panel/helper/internal/audit"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

type clock struct{ t time.Time }

func (c *clock) now() time.Time          { return c.t }
func (c *clock) advance(d time.Duration) { c.t = c.t.Add(d) }

type fakePasswords map[string]string

func (f fakePasswords) Check(_ context.Context, user, password, _ string) error {
	if want, ok := f[user]; ok && want == password {
		return nil
	}
	return ErrBadCredentials
}

type fixture struct {
	svc   *Service
	clock *clock
	dir   string
}

func newFixture(t *testing.T, claimed bool) *fixture {
	t.Helper()
	dir := t.TempDir()
	if claimed {
		if err := os.WriteFile(filepath.Join(dir, claimedFile), nil, 0o600); err != nil {
			t.Fatal(err)
		}
	} else if err := os.WriteFile(filepath.Join(dir, claimTokenFile), []byte("claim-123\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	c := &clock{t: time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)}
	svc := &Service{
		Passwords: fakePasswords{"alice": "a-pass", "bob": "b-pass", "root": "r-pass"},
		Tickets:   NewTickets(c.now),
		Limiter:   NewLimiter(c.now),
		Claim:     Claim{StateDir: dir},
		Groups: func(u string) ([]string, error) {
			if u == "alice" {
				return []string{"alice", "sudo"}, nil
			}
			return []string{u}, nil
		},
		Audit:       audit.New(slog.New(slog.NewTextHandler(io.Discard, nil))),
		AdminGroups: []string{"sudo", "wheel"},
		IsRoot:      func(u string) bool { return u == "root" },
	}
	return &fixture{svc: svc, clock: c, dir: dir}
}

func params(user, pass string) protocol.AuthLoginParams {
	return protocol.AuthLoginParams{Username: user, Password: pass, RemoteIp: "203.0.113.7"}
}

func withClaim(p protocol.AuthLoginParams, token string) protocol.AuthLoginParams {
	p.ClaimToken = &token
	return p
}

func code(t *testing.T, err error) protocol.RpcErrorCode {
	t.Helper()
	var rpcErr *rpc.Error
	if !errors.As(err, &rpcErr) {
		t.Fatalf("want *rpc.Error, got %v", err)
	}
	return rpcErr.Code
}

func TestLoginRolesFromGroups(t *testing.T) {
	f := newFixture(t, true)
	admin, err := f.svc.login(context.Background(), rpc.Caller{}, params("alice", "a-pass"))
	if err != nil || admin.Role != protocol.AuthRoleAdmin {
		t.Fatalf("alice: %+v %v", admin, err)
	}
	viewer, err := f.svc.login(context.Background(), rpc.Caller{}, params("bob", "b-pass"))
	if err != nil || viewer.Role != protocol.AuthRoleViewer {
		t.Fatalf("bob: %+v %v", viewer, err)
	}
	if len(admin.Ticket) < 43 || admin.Ticket == viewer.Ticket {
		t.Fatalf("tickets must be long and unique: %q %q", admin.Ticket, viewer.Ticket)
	}
}

func TestLoginWrongPasswordIsGeneric(t *testing.T) {
	f := newFixture(t, true)
	_, errWrong := f.svc.login(context.Background(), rpc.Caller{}, params("alice", "nope"))
	_, errUnknown := f.svc.login(context.Background(), rpc.Caller{}, params("mallory", "nope"))
	if errWrong.Error() != errUnknown.Error() {
		t.Fatalf("unknown user and wrong password must look the same: %v / %v", errWrong, errUnknown)
	}
}

func TestLoginRejectsBadInput(t *testing.T) {
	f := newFixture(t, true)
	for _, p := range []protocol.AuthLoginParams{
		params("Alice;rm", "x"),
		params("../etc", "x"),
		{Username: "alice", Password: "a-pass", RemoteIp: "not-an-ip"},
		params("alice", ""),
	} {
		if _, err := f.svc.login(context.Background(), rpc.Caller{}, p); err == nil {
			t.Errorf("accepted %+v", p)
		}
	}
}

func TestRootDeniedAfterClaimUnlessAllowed(t *testing.T) {
	f := newFixture(t, true)
	_, err := f.svc.login(context.Background(), rpc.Caller{}, params("root", "r-pass"))
	if code(t, err) != protocol.RpcErrorCodeForbidden {
		t.Fatalf("root should be forbidden, got %v", err)
	}
	f.svc.AllowRoot = true
	if _, err := f.svc.login(context.Background(), rpc.Caller{}, params("root", "r-pass")); err != nil {
		t.Fatalf("allow_root: %v", err)
	}
}

func TestClaimFlow(t *testing.T) {
	f := newFixture(t, false)
	ctx := context.Background()
	if _, err := f.svc.login(ctx, rpc.Caller{}, params("alice", "a-pass")); code(t, err) != protocol.RpcErrorCodeClaimRequired {
		t.Fatalf("no token: %v", err)
	}
	if _, err := f.svc.login(ctx, rpc.Caller{}, withClaim(params("alice", "a-pass"), "wrong")); code(t, err) != protocol.RpcErrorCodeClaimRequired {
		t.Fatalf("wrong token: %v", err)
	}
	// A right token with a wrong password must not claim the panel.
	if _, err := f.svc.login(ctx, rpc.Caller{}, withClaim(params("alice", "bad"), "claim-123")); code(t, err) != protocol.RpcErrorCodeUnauthenticated {
		t.Fatalf("wrong password: %v", err)
	}
	if f.svc.Claim.Claimed() {
		t.Fatal("claimed after a failed login")
	}
	// Outside setup mode root can't claim, even with the token: the
	// server already has an admin account to use.
	if _, err := f.svc.login(ctx, rpc.Caller{}, withClaim(params("root", "r-pass"), "claim-123")); code(t, err) != protocol.RpcErrorCodeForbidden {
		t.Fatalf("root claim outside setup mode: %v", err)
	}
	if _, err := f.svc.login(ctx, rpc.Caller{}, withClaim(params("alice", "a-pass"), "claim-123")); err != nil {
		t.Fatalf("claim: %v", err)
	}
	if !f.svc.Claim.Claimed() {
		t.Fatal("not claimed")
	}
	if _, err := os.Stat(filepath.Join(f.dir, claimTokenFile)); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("claim token must be deleted after use")
	}
}

func enterSetupMode(t *testing.T, f *fixture) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(f.dir, setupModeFile), nil, 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestSetupModeRootSession(t *testing.T) {
	f := newFixture(t, false)
	enterSetupMode(t, f)
	ctx := context.Background()
	status, _ := f.svc.status(ctx, rpc.Caller{}, rpc.NoParams{})
	if !status.SetupMode || status.Claimed {
		t.Fatalf("status: %+v", status)
	}
	if _, err := f.svc.login(ctx, rpc.Caller{}, params("root", "r-pass")); code(t, err) != protocol.RpcErrorCodeClaimRequired {
		t.Fatalf("root without token: %v", err)
	}
	res, err := f.svc.login(ctx, rpc.Caller{}, withClaim(params("root", "r-pass"), "claim-123"))
	if err != nil || !res.SetupOnly {
		t.Fatalf("root setup login: %+v %v", res, err)
	}
	caller, err := f.svc.Tickets.Authorize(ctx, res.Ticket)
	if err != nil || !caller.SetupOnly {
		t.Fatalf("caller: %+v %v", caller, err)
	}
	// The token survives the claim, so root can come back (a closed tab)...
	if _, err := os.Stat(filepath.Join(f.dir, claimTokenFile)); err != nil {
		t.Fatal("claim token must be kept until setup ends")
	}
	// ...but still needs it after the claim.
	if _, err := f.svc.login(ctx, rpc.Caller{}, params("root", "r-pass")); code(t, err) != protocol.RpcErrorCodeClaimRequired {
		t.Fatalf("root after claim without token: %v", err)
	}
	second, err := f.svc.login(ctx, rpc.Caller{}, withClaim(params("root", "r-pass"), "claim-123"))
	if err != nil {
		t.Fatalf("root again: %v", err)
	}

	f.svc.EndSetup("root", "admin-user job succeeded")
	for _, tk := range []string{res.Ticket, second.Ticket} {
		if _, err := f.svc.Tickets.Authorize(ctx, tk); err == nil {
			t.Fatal("setup session survived the end of setup")
		}
	}
	if f.svc.Claim.SetupMode() {
		t.Fatal("still in setup mode")
	}
	if _, err := os.Stat(filepath.Join(f.dir, claimTokenFile)); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("claim token must go when setup ends")
	}
	if _, err := f.svc.login(ctx, rpc.Caller{}, withClaim(params("root", "r-pass"), "claim-123")); code(t, err) != protocol.RpcErrorCodeForbidden {
		t.Fatalf("root after setup: %v", err)
	}
}

func TestSetupModeEndsWhenAnAdminLogsIn(t *testing.T) {
	f := newFixture(t, true)
	enterSetupMode(t, f)
	ctx := context.Background()
	if _, err := f.svc.login(ctx, rpc.Caller{}, params("bob", "b-pass")); err != nil {
		t.Fatal(err)
	}
	if !f.svc.Claim.SetupMode() {
		t.Fatal("a viewer's login must not end setup mode")
	}
	res, err := f.svc.login(ctx, rpc.Caller{}, params("alice", "a-pass"))
	if err != nil || res.SetupOnly {
		t.Fatalf("alice: %+v %v", res, err)
	}
	if f.svc.Claim.SetupMode() {
		t.Fatal("an admin's login must end setup mode")
	}
}

func TestAllowRootIsNotSetupOnly(t *testing.T) {
	f := newFixture(t, true)
	enterSetupMode(t, f)
	f.svc.AllowRoot = true
	res, err := f.svc.login(context.Background(), rpc.Caller{}, params("root", "r-pass"))
	if err != nil || res.SetupOnly {
		t.Fatalf("allow_root: %+v %v", res, err)
	}
}

func TestClaimTokenGuessesAreLimited(t *testing.T) {
	f := newFixture(t, false)
	for i := 0; i < limiterMaxFailures; i++ {
		_, _ = f.svc.login(context.Background(), rpc.Caller{}, withClaim(params("alice", "a-pass"), "guess"))
	}
	_, err := f.svc.login(context.Background(), rpc.Caller{}, withClaim(params("alice", "a-pass"), "claim-123"))
	if code(t, err) != protocol.RpcErrorCodeRateLimited {
		t.Fatalf("want rate_limited, got %v", err)
	}
}

func TestLoginRateLimitPerUser(t *testing.T) {
	f := newFixture(t, true)
	ctx := context.Background()
	for i := 0; i < limiterMaxFailures; i++ {
		_, _ = f.svc.login(ctx, rpc.Caller{}, params("alice", "nope"))
	}
	if _, err := f.svc.login(ctx, rpc.Caller{}, params("alice", "a-pass")); code(t, err) != protocol.RpcErrorCodeRateLimited {
		t.Fatalf("want rate_limited, got %v", err)
	}
	// Other users are unaffected.
	if _, err := f.svc.login(ctx, rpc.Caller{}, params("bob", "b-pass")); err != nil {
		t.Fatal(err)
	}
	f.clock.advance(limiterWindow + time.Second)
	if _, err := f.svc.login(ctx, rpc.Caller{}, params("alice", "a-pass")); err != nil {
		t.Fatalf("after the window: %v", err)
	}
}

func TestTicketExpiry(t *testing.T) {
	f := newFixture(t, true)
	ctx := context.Background()
	res, _ := f.svc.login(ctx, rpc.Caller{}, params("alice", "a-pass"))
	if _, err := f.svc.Tickets.Authorize(ctx, res.Ticket); err != nil {
		t.Fatal(err)
	}
	// Activity keeps it alive past the idle limit...
	for i := 0; i < 3; i++ {
		f.clock.advance(TicketIdleTTL - time.Minute)
		if _, err := f.svc.Tickets.Authorize(ctx, res.Ticket); err != nil {
			t.Fatalf("active ticket expired: %v", err)
		}
	}
	// ...but not after going idle.
	f.clock.advance(TicketIdleTTL + time.Second)
	if _, err := f.svc.Tickets.Authorize(ctx, res.Ticket); err == nil {
		t.Fatal("idle ticket still valid")
	}

	res, _ = f.svc.login(ctx, rpc.Caller{}, params("alice", "a-pass"))
	for elapsed := time.Duration(0); elapsed < TicketAbsoluteTTL; elapsed += 20 * time.Minute {
		f.clock.advance(20 * time.Minute)
		_, _ = f.svc.Tickets.Authorize(ctx, res.Ticket)
	}
	f.clock.advance(time.Minute)
	if _, err := f.svc.Tickets.Authorize(ctx, res.Ticket); err == nil {
		t.Fatal("ticket outlived the absolute limit")
	}
}

func TestLogoutRevokes(t *testing.T) {
	f := newFixture(t, true)
	ctx := context.Background()
	res, _ := f.svc.login(ctx, rpc.Caller{}, params("alice", "a-pass"))
	caller, _ := f.svc.Tickets.Authorize(ctx, res.Ticket)
	if _, err := f.svc.logout(ctx, caller, rpc.NoParams{}); err != nil {
		t.Fatal(err)
	}
	if _, err := f.svc.Tickets.Authorize(ctx, res.Ticket); err == nil {
		t.Fatal("ticket valid after logout")
	}
}

func TestReauthRefreshesLastAuth(t *testing.T) {
	f := newFixture(t, true)
	ctx := context.Background()
	res, _ := f.svc.login(ctx, rpc.Caller{}, params("alice", "a-pass"))
	f.clock.advance(10 * time.Minute)
	caller, _ := f.svc.Tickets.Authorize(ctx, res.Ticket)
	if _, err := f.svc.reauth(ctx, caller, protocol.AuthReauthParams{Password: "nope"}); code(t, err) != protocol.RpcErrorCodeBadRequest {
		t.Fatalf("wrong password: %v", err)
	}
	out, err := f.svc.reauth(ctx, caller, protocol.AuthReauthParams{Password: "a-pass"})
	if err != nil || !out.ReauthenticatedAt.Equal(f.clock.t) {
		t.Fatalf("reauth: %+v %v", out, err)
	}
	after, _ := f.svc.Tickets.Authorize(ctx, res.Ticket)
	if !after.LastAuthAt.Equal(f.clock.t) {
		t.Fatal("LastAuthAt not refreshed")
	}
}

func TestTicketStoreIsBounded(t *testing.T) {
	c := &clock{t: time.Now()}
	s := NewTickets(c.now)
	first, _, _ := s.Issue("a", protocol.AuthRoleViewer, false)
	for i := 0; i < maxTickets; i++ {
		c.advance(time.Millisecond)
		_, _, _ = s.Issue("a", protocol.AuthRoleViewer, false)
	}
	if len(s.byID) > maxTickets {
		t.Fatalf("store grew to %d", len(s.byID))
	}
	if _, ok := s.Get(first); ok {
		t.Fatal("oldest ticket should have been evicted")
	}
}

func TestRootPolicyChangesLiveAndEndsRootSessions(t *testing.T) {
	f := newFixture(t, true)
	f.svc.SetAllowRoot(true)
	if _, err := f.svc.login(context.Background(), rpc.Caller{}, params("root", "r-pass")); err != nil {
		t.Fatalf("root allowed: %v", err)
	}
	if _, err := f.svc.login(context.Background(), rpc.Caller{}, params("alice", "a-pass")); err != nil {
		t.Fatal(err)
	}
	f.svc.SetAllowRoot(false)
	if n := f.svc.EndSessionsOf("root"); n != 1 {
		t.Fatalf("ended %d root sessions, want 1", n)
	}
	if _, err := f.svc.login(context.Background(), rpc.Caller{}, params("root", "r-pass")); code(t, err) != protocol.RpcErrorCodeForbidden {
		t.Fatalf("root should be refused once turned off, got %v", err)
	}
}
