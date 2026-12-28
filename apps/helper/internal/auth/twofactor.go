package auth

import (
	"context"
	"errors"
	"fmt"
	"time"

	"panel/helper/internal/audit"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
	"panel/helper/internal/totp"
)

// enrolmentTTL is how long a started enrolment waits for its first code:
// long enough to find the phone and install an app, short enough that a
// forgotten tab doesn't leave a secret lying in memory.
const enrolmentTTL = 15 * time.Minute

type pendingEnrolment struct {
	secret  string
	expires time.Time
}

// checkSecondStep asks for the app code once the password was right, when
// the account has two-step login. A missing code and a wrong one both come
// back as totp_required, so the login form keeps showing the code field.
func (s *Service) checkSecondStep(p protocol.AuthLoginParams, event audit.Event) error {
	if s.TOTP == nil {
		return nil
	}
	rec, err := s.TOTP.Get(p.Username)
	if err != nil {
		return err
	}
	if rec == nil {
		return nil
	}
	if p.TotpCode == nil || *p.TotpCode == "" {
		return rpc.Errorf(protocol.RpcErrorCodeTotpRequired, "Enter the 6-digit code from your authenticator app.")
	}
	ok, usedRecovery, err := s.TOTP.Check(p.Username, *p.TotpCode, s.now())
	if err != nil {
		return err
	}
	if !ok {
		// Counts against the same budget as a wrong password: six digits
		// are guessable without it.
		s.Limiter.Fail(p.Username)
		event.Detail = "wrong two-step code"
		s.Audit.Record(event)
		return rpc.Errorf(protocol.RpcErrorCodeTotpRequired, "That code didn't match. Codes change every 30 seconds; check the phone's clock is right.")
	}
	if usedRecovery {
		s.Audit.Record(audit.Event{Action: "totp.recovery", User: p.Username, RemoteIP: p.RemoteIp, OK: true, Detail: "a recovery code was used to log in"})
	}
	return nil
}

func (s *Service) requireTOTP() error {
	if s.TOTP == nil {
		return rpc.Errorf(protocol.RpcErrorCodeConflict, "Two-step login isn't available on this server.")
	}
	return nil
}

// refuseSetupOrRoot keeps root and setup sessions out of account changes:
// root can't log in to the panel after setup, so it has nothing to secure.
func (s *Service) refuseSetupOrRoot(c rpc.Caller) error {
	if c.SetupOnly || s.IsRoot(c.User) {
		return rpc.Errorf(protocol.RpcErrorCodeForbidden, "Root's setup session can't change account settings.")
	}
	return nil
}

func (s *Service) totpStatus(_ context.Context, c rpc.Caller, _ rpc.NoParams) (protocol.TotpStatusResult, error) {
	if s.TOTP == nil {
		return protocol.TotpStatusResult{}, nil
	}
	rec, err := s.TOTP.Get(c.User)
	if err != nil || rec == nil {
		return protocol.TotpStatusResult{}, err
	}
	at := rec.EnabledAt.UTC()
	return protocol.TotpStatusResult{Enabled: true, EnabledAt: &at, RecoveryCodesLeft: len(rec.Recovery)}, nil
}

func (s *Service) totpEnrollStart(_ context.Context, c rpc.Caller, _ rpc.NoParams) (protocol.TotpEnrollStartResult, error) {
	if err := s.requireTOTP(); err != nil {
		return protocol.TotpEnrollStartResult{}, err
	}
	if err := s.refuseSetupOrRoot(c); err != nil {
		return protocol.TotpEnrollStartResult{}, err
	}
	if rec, err := s.TOTP.Get(c.User); err != nil {
		return protocol.TotpEnrollStartResult{}, err
	} else if rec != nil {
		return protocol.TotpEnrollStartResult{}, rpc.Errorf(protocol.RpcErrorCodeConflict, "Two-step login is already on. Turn it off first to move it to another phone.")
	}
	secret, err := totp.NewSecret()
	if err != nil {
		return protocol.TotpEnrollStartResult{}, err
	}
	s.pendingMu.Lock()
	if s.pending == nil {
		s.pending = map[string]pendingEnrolment{}
	}
	s.pending[c.User] = pendingEnrolment{secret: secret, expires: s.now().Add(enrolmentTTL)}
	s.pendingMu.Unlock()
	issuer := s.Issuer
	if issuer == "" {
		issuer = "Panel"
	}
	return protocol.TotpEnrollStartResult{Secret: secret, Uri: totp.URI(issuer, c.User, secret)}, nil
}

func (s *Service) totpEnrollConfirm(_ context.Context, c rpc.Caller, p protocol.TotpEnrollConfirmParams) (protocol.TotpEnrollConfirmResult, error) {
	if err := s.requireTOTP(); err != nil {
		return protocol.TotpEnrollConfirmResult{}, err
	}
	s.pendingMu.Lock()
	pending, ok := s.pending[c.User]
	s.pendingMu.Unlock()
	if !ok || s.now().After(pending.expires) {
		return protocol.TotpEnrollConfirmResult{}, rpc.Errorf(protocol.RpcErrorCodeConflict, "The setup expired. Start again to get a new QR code.")
	}
	if s.Limiter.Blocked(c.User) {
		return protocol.TotpEnrollConfirmResult{}, rpc.Errorf(protocol.RpcErrorCodeRateLimited, "Too many failed attempts. Try again later.")
	}
	step, ok := totp.Verify(pending.secret, p.Code, s.now(), 0)
	if !ok {
		s.Limiter.Fail(c.User)
		return protocol.TotpEnrollConfirmResult{}, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "That code didn't match. Check the phone's clock is right and type the code showing now.")
	}
	codes, hashes, err := totp.NewRecoveryCodes()
	if err != nil {
		return protocol.TotpEnrollConfirmResult{}, err
	}
	if err := s.TOTP.Put(c.User, totp.Record{Secret: pending.secret, EnabledAt: s.now().UTC(), Recovery: hashes, LastStep: step}); err != nil {
		return protocol.TotpEnrollConfirmResult{}, err
	}
	s.pendingMu.Lock()
	delete(s.pending, c.User)
	s.pendingMu.Unlock()
	s.Limiter.Reset(c.User)
	s.Audit.Record(audit.Event{Action: "totp.enable", User: c.User, OK: true})
	return protocol.TotpEnrollConfirmResult{RecoveryCodes: codes}, nil
}

// totpDisable needs both the password and a code: a borrowed unlocked
// laptop alone can't remove the second step.
func (s *Service) totpDisable(ctx context.Context, c rpc.Caller, p protocol.TotpDisableParams) (protocol.TotpDisableResult, error) {
	if err := s.requireTOTP(); err != nil {
		return protocol.TotpDisableResult{}, err
	}
	if s.Limiter.Blocked(c.User) {
		return protocol.TotpDisableResult{}, rpc.Errorf(protocol.RpcErrorCodeRateLimited, "Too many failed attempts. Try again later.")
	}
	if err := s.Passwords.Check(ctx, c.User, p.Password, ""); err != nil {
		if errors.Is(err, ErrBadCredentials) {
			s.Limiter.Fail(c.User)
			// bad_request: the session itself is still logged in.
			return protocol.TotpDisableResult{}, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "Wrong password.")
		}
		return protocol.TotpDisableResult{}, err
	}
	ok, _, err := s.TOTP.Check(c.User, p.Code, s.now())
	if errors.Is(err, totp.ErrNotEnabled) {
		return protocol.TotpDisableResult{Disabled: false}, nil
	}
	if err != nil {
		return protocol.TotpDisableResult{}, err
	}
	if !ok {
		s.Limiter.Fail(c.User)
		return protocol.TotpDisableResult{}, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "That code didn't match.")
	}
	if _, err := s.TOTP.Delete(c.User); err != nil {
		return protocol.TotpDisableResult{}, err
	}
	s.Limiter.Reset(c.User)
	s.Audit.Record(audit.Event{Action: "totp.disable", User: c.User, OK: true})
	return protocol.TotpDisableResult{Disabled: true}, nil
}

// totpReset is an admin turning off someone's two-step login after they
// lost their phone and their recovery codes.
func (s *Service) totpReset(_ context.Context, c rpc.Caller, p protocol.TotpResetParams) (protocol.TotpDisableResult, error) {
	if err := s.requireTOTP(); err != nil {
		return protocol.TotpDisableResult{}, err
	}
	if !usernamePattern.MatchString(p.User) {
		return protocol.TotpDisableResult{}, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "user must be a Linux user name")
	}
	on, err := s.TOTP.Delete(p.User)
	if err != nil {
		return protocol.TotpDisableResult{}, err
	}
	if on {
		// Whoever holds the lost phone may be logged in already.
		keep := ""
		if p.User == c.User {
			keep = c.Ticket
		}
		n := s.Tickets.RevokeUser(p.User, keep)
		s.Audit.Record(audit.Event{Action: "totp.reset", User: c.User, OK: true, Detail: fmt.Sprintf("for %s; %d session(s) logged out", p.User, n)})
	}
	return protocol.TotpDisableResult{Disabled: on}, nil
}

// SecondStepWindow is how long a two-step code counts for the browser
// terminal: the same 5 minutes as the password (rpc.ReauthWindow).
const SecondStepWindow = rpc.ReauthWindow

func (s *Service) hasSecondStep(user string) bool {
	if s.TOTP == nil {
		return false
	}
	rec, err := s.TOTP.Get(user)
	return err == nil && rec != nil
}

// RequireSecondStep asks a session for its two-step code again, for the
// browser terminal: a stolen panel session must not quietly become a
// shell. Accounts without two-step login pass. A code given by this
// session in the last 5 minutes (at login, or for another tab) counts, so
// several tabs don't each need one: a code can't be used twice.
func (s *Service) RequireSecondStep(ticket, user string, code *string, remoteIP string) error {
	if !s.hasSecondStep(user) {
		return nil
	}
	if t, ok := s.Tickets.Get(ticket); ok && !t.SecondStepAt.IsZero() && s.now().Sub(t.SecondStepAt) <= SecondStepWindow {
		return nil
	}
	if s.Limiter.Blocked(user) {
		return rpc.Errorf(protocol.RpcErrorCodeRateLimited, "Too many failed attempts. Try again later.")
	}
	event := audit.Event{Action: "terminal.secondStep", User: user, RemoteIP: remoteIP}
	if err := s.checkSecondStep(protocol.AuthLoginParams{Username: user, TotpCode: code, RemoteIp: remoteIP}, event); err != nil {
		return err
	}
	s.Tickets.SecondStepPassed(ticket)
	return nil
}
