package auth

import (
	"context"
	"errors"
	"testing"
	"time"

	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
	"panel/helper/internal/totp"
)

// withAccounts adds the password setter, person check and TOTP store.
func withAccounts(t *testing.T, f *fixture) map[string]string {
	t.Helper()
	set := map[string]string{}
	f.svc.SetPassword = func(_ context.Context, user, pw string) error {
		if pw == "chpasswd-says-no" {
			return errors.New("exit 1")
		}
		set[user] = pw
		return nil
	}
	f.svc.IsPerson = func(u string) bool { return u == "alice" || u == "bob" }
	f.svc.TOTP = &totp.Store{Dir: t.TempDir()}
	f.svc.Now = f.clock.now
	return set
}

func loginAs(t *testing.T, f *fixture, user, pass string) rpc.Caller {
	t.Helper()
	res, err := f.svc.login(context.Background(), rpc.Caller{}, params(user, pass))
	if err != nil {
		t.Fatal(err)
	}
	c, err := f.svc.Tickets.Authorize(context.Background(), res.Ticket)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestPasswordChangeChecksCurrentAndLogsOutOthers(t *testing.T) {
	f := newFixture(t, true)
	set := withAccounts(t, f)
	ctx := context.Background()
	other := loginAs(t, f, "alice", "a-pass")
	me := loginAs(t, f, "alice", "a-pass")

	if _, err := f.svc.passwordChange(ctx, me, protocol.AccountPasswordChangeParams{CurrentPassword: "nope", NewPassword: "a-new-long-pass"}); code(t, err) != protocol.RpcErrorCodeBadRequest {
		t.Fatal("a wrong current password must be refused")
	}
	if _, err := f.svc.passwordChange(ctx, me, protocol.AccountPasswordChangeParams{CurrentPassword: "a-pass", NewPassword: "short"}); code(t, err) != protocol.RpcErrorCodeBadRequest {
		t.Fatal("a short password must be refused")
	}
	if _, err := f.svc.passwordChange(ctx, me, protocol.AccountPasswordChangeParams{CurrentPassword: "a-pass", NewPassword: "line\nbreak-pass"}); code(t, err) != protocol.RpcErrorCodeBadRequest {
		t.Fatal("a newline must be refused")
	}
	res, err := f.svc.passwordChange(ctx, me, protocol.AccountPasswordChangeParams{CurrentPassword: "a-pass", NewPassword: "a-new-long-pass"})
	if err != nil || !res.Changed || res.LoggedOut != 1 || set["alice"] != "a-new-long-pass" {
		t.Fatalf("change: %+v %v %v", res, err, set)
	}
	if _, ok := f.svc.Tickets.Get(other.Ticket); ok {
		t.Fatal("the other session should be logged out")
	}
	if _, ok := f.svc.Tickets.Get(me.Ticket); !ok {
		t.Fatal("the caller's own session stays")
	}
}

func TestPasswordSetRefusesRootAndServiceAccounts(t *testing.T) {
	f := newFixture(t, true)
	set := withAccounts(t, f)
	ctx := context.Background()
	admin := loginAs(t, f, "alice", "a-pass")
	bob := loginAs(t, f, "bob", "b-pass")
	for _, u := range []string{"root", "www-data"} {
		if _, err := f.svc.passwordSet(ctx, admin, protocol.AccountPasswordSetParams{User: u, NewPassword: "long-enough-pass"}); code(t, err) != protocol.RpcErrorCodeForbidden {
			t.Fatalf("%s must be refused", u)
		}
	}
	res, err := f.svc.passwordSet(ctx, admin, protocol.AccountPasswordSetParams{User: "bob", NewPassword: "long-enough-pass"})
	if err != nil || res.LoggedOut != 1 || set["bob"] != "long-enough-pass" {
		t.Fatalf("set: %+v %v", res, err)
	}
	if _, ok := f.svc.Tickets.Get(bob.Ticket); ok {
		t.Fatal("bob's session should end")
	}
	if _, err := f.svc.passwordSet(ctx, admin, protocol.AccountPasswordSetParams{User: "bob", NewPassword: "chpasswd-says-no"}); code(t, err) != protocol.RpcErrorCodeConflict {
		t.Fatal("a chpasswd failure is reported")
	}
}

func TestRevokeOnlyOwnUnlessAdmin(t *testing.T) {
	f := newFixture(t, true)
	withAccounts(t, f)
	ctx := context.Background()
	admin := loginAs(t, f, "alice", "a-pass")
	bob := loginAs(t, f, "bob", "b-pass")
	if _, err := f.svc.revoke(ctx, bob, protocol.AuthRevokeParams{Ticket: admin.Ticket}); code(t, err) != protocol.RpcErrorCodeForbidden {
		t.Fatal("a viewer can't end an admin's session")
	}
	if res, err := f.svc.revoke(ctx, admin, protocol.AuthRevokeParams{Ticket: bob.Ticket}); err != nil || !res.Revoked {
		t.Fatalf("admin revoke: %v %v", res, err)
	}
	if res, _ := f.svc.revoke(ctx, admin, protocol.AuthRevokeParams{Ticket: bob.Ticket}); res.Revoked {
		t.Fatal("an ended session reports false")
	}
}

func TestTwoStepLogin(t *testing.T) {
	f := newFixture(t, true)
	withAccounts(t, f)
	ctx := context.Background()
	me := loginAs(t, f, "bob", "b-pass")

	start, err := f.svc.totpEnrollStart(ctx, me, rpc.NoParams{})
	if err != nil || start.Secret == "" {
		t.Fatalf("start: %v", err)
	}
	if _, err := f.svc.totpEnrollConfirm(ctx, me, protocol.TotpEnrollConfirmParams{Code: "000000"}); code(t, err) != protocol.RpcErrorCodeBadRequest {
		t.Fatal("a wrong first code is refused")
	}
	now, _ := totp.Code(start.Secret, totp.Step(f.clock.now()))
	conf, err := f.svc.totpEnrollConfirm(ctx, me, protocol.TotpEnrollConfirmParams{Code: now})
	if err != nil || len(conf.RecoveryCodes) != totp.RecoveryCodes {
		t.Fatalf("confirm: %v", err)
	}
	if st, _ := f.svc.totpStatus(ctx, me, rpc.NoParams{}); !st.Enabled || st.RecoveryCodesLeft != totp.RecoveryCodes {
		t.Fatalf("status %+v", st)
	}

	// The password alone is no longer enough.
	if _, err := f.svc.login(ctx, rpc.Caller{}, params("bob", "b-pass")); code(t, err) != protocol.RpcErrorCodeTotpRequired {
		t.Fatal("login without the code must ask for it")
	}
	// The code used to enrol can't log in (replay).
	p := params("bob", "b-pass")
	p.TotpCode = &now
	if _, err := f.svc.login(ctx, rpc.Caller{}, p); code(t, err) != protocol.RpcErrorCodeTotpRequired {
		t.Fatal("a used code must be refused")
	}
	f.clock.advance(totp.Period)
	next, _ := totp.Code(start.Secret, totp.Step(f.clock.now()))
	p.TotpCode = &next
	if _, err := f.svc.login(ctx, rpc.Caller{}, p); err != nil {
		t.Fatalf("login with code: %v", err)
	}
	rec := conf.RecoveryCodes[0]
	p.TotpCode = &rec
	if _, err := f.svc.login(ctx, rpc.Caller{}, p); err != nil {
		t.Fatalf("login with a recovery code: %v", err)
	}

	// Turning it off needs the password and a code.
	f.clock.advance(totp.Period)
	off, _ := totp.Code(start.Secret, totp.Step(f.clock.now()))
	if _, err := f.svc.totpDisable(ctx, me, protocol.TotpDisableParams{Password: "wrong", Code: off}); code(t, err) != protocol.RpcErrorCodeBadRequest {
		t.Fatal("disable needs the password")
	}
	if res, err := f.svc.totpDisable(ctx, me, protocol.TotpDisableParams{Password: "b-pass", Code: off}); err != nil || !res.Disabled {
		t.Fatalf("disable: %v %v", res, err)
	}
	if _, err := f.svc.login(ctx, rpc.Caller{}, params("bob", "b-pass")); err != nil {
		t.Fatalf("password alone works again: %v", err)
	}
}

func TestTotpResetByAdminLogsOutTheAccount(t *testing.T) {
	f := newFixture(t, true)
	withAccounts(t, f)
	ctx := context.Background()
	admin := loginAs(t, f, "alice", "a-pass")
	bob := loginAs(t, f, "bob", "b-pass")
	if err := f.svc.TOTP.Put("bob", totp.Record{Secret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"}); err != nil {
		t.Fatal(err)
	}
	if res, err := f.svc.totpReset(ctx, admin, protocol.TotpResetParams{User: "bob"}); err != nil || !res.Disabled {
		t.Fatalf("reset: %v %v", res, err)
	}
	if _, ok := f.svc.Tickets.Get(bob.Ticket); ok {
		t.Fatal("bob's sessions end on a reset")
	}
}

// The browser terminal asks for the two-step code again once the last one
// is more than 5 minutes old, and one code covers several tabs.
func TestRequireSecondStepForTheTerminal(t *testing.T) {
	f := newFixture(t, true)
	withAccounts(t, f)
	ctx := context.Background()
	me := loginAs(t, f, "bob", "b-pass")
	if err := f.svc.RequireSecondStep(me.Ticket, "bob", nil, "203.0.113.1"); err != nil {
		t.Fatalf("no two-step login, nothing to ask: %v", err)
	}
	start, _ := f.svc.totpEnrollStart(ctx, me, rpc.NoParams{})
	enrol, _ := totp.Code(start.Secret, totp.Step(f.clock.now()))
	if _, err := f.svc.totpEnrollConfirm(ctx, me, protocol.TotpEnrollConfirmParams{Code: enrol}); err != nil {
		t.Fatal(err)
	}
	f.clock.advance(totp.Period)
	p := params("bob", "b-pass")
	c, _ := totp.Code(start.Secret, totp.Step(f.clock.now()))
	p.TotpCode = &c
	res, err := f.svc.login(ctx, rpc.Caller{}, p)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.svc.RequireSecondStep(res.Ticket, "bob", nil, ""); err != nil {
		t.Fatalf("the login's own code counts for 5 minutes: %v", err)
	}
	f.clock.advance(SecondStepWindow + time.Second)
	if err := f.svc.RequireSecondStep(res.Ticket, "bob", nil, ""); code(t, err) != protocol.RpcErrorCodeTotpRequired {
		t.Fatalf("an old code doesn't: %v", err)
	}
	if err := f.svc.RequireSecondStep(res.Ticket, "bob", &c, ""); code(t, err) != protocol.RpcErrorCodeTotpRequired {
		t.Fatal("a used code is refused")
	}
	fresh, _ := totp.Code(start.Secret, totp.Step(f.clock.now()))
	if err := f.svc.RequireSecondStep(res.Ticket, "bob", &fresh, ""); err != nil {
		t.Fatalf("a fresh code: %v", err)
	}
	if err := f.svc.RequireSecondStep(res.Ticket, "bob", nil, ""); err != nil {
		t.Fatalf("a second tab needs none: %v", err)
	}
}

func TestRevokeTellsTheTerminal(t *testing.T) {
	f := newFixture(t, true)
	calls := 0
	f.svc.Tickets.OnRevoke = func() { calls++ }
	me := loginAs(t, f, "bob", "b-pass")
	f.svc.Tickets.Revoke(me.Ticket)
	f.svc.Tickets.RevokeUser("alice", "")
	if calls != 2 {
		t.Fatalf("OnRevoke called %d times", calls)
	}
	if f.svc.Tickets.Touch(me.Ticket) {
		t.Fatal("a revoked ticket can't be touched")
	}
}
