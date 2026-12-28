// Package auth logs users in with their system password (PAM), issues the
// privilege tickets every other call carries, and enforces the root and
// claim policies.
package auth

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"os/user"
	"regexp"
	"sync"
	"time"

	"panel/helper/internal/audit"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
	"panel/helper/internal/totp"
)

// usernamePattern follows Debian's default NAME_REGEX (plus a trailing $ for
// machine accounts). Anything else never reaches PAM.
var usernamePattern = regexp.MustCompile(`^[a-z_][a-z0-9_-]{0,30}\$?$`)

// claimLimiterKey shares one failure budget across every claim-token guess.
const claimLimiterKey = "\x00claim"

// Service implements the auth.* methods.
type Service struct {
	Passwords PasswordChecker
	Tickets   *Tickets
	Limiter   *Limiter
	Claim     Claim
	Groups    GroupLookup
	Audit     *audit.Logger
	// AllowRoot is auth.allow_root at start. Settings › Access changes it
	// while the helper runs (SetAllowRoot), so login reads it under rootMu.
	AllowRoot   bool
	AdminGroups []string
	// IsRoot reports whether a username maps to uid 0. Swappable in tests.
	IsRoot func(username string) bool
	// TOTP keeps two-step login records; nil turns two-step login off.
	TOTP *totp.Store
	// Issuer names this server in authenticator apps ("Panel (web-1)").
	Issuer string
	// SetPassword runs chpasswd for user, the password on stdin.
	SetPassword func(ctx context.Context, user, password string) error
	// IsPerson reports whether user is a person's account (UID 1000-59999),
	// the only kind whose password the panel changes.
	IsPerson func(username string) bool
	// Now is the clock for TOTP codes; nil means time.Now.
	Now func() time.Time

	pendingMu sync.Mutex
	pending   map[string]pendingEnrolment

	rootMu sync.RWMutex
}

// SetAllowRoot changes the root policy in force, after access.rootLogin
// wrote it to the config file.
func (s *Service) SetAllowRoot(allow bool) {
	s.rootMu.Lock()
	defer s.rootMu.Unlock()
	s.AllowRoot = allow
}

func (s *Service) rootAllowed() bool {
	s.rootMu.RLock()
	defer s.rootMu.RUnlock()
	return s.AllowRoot
}

// EndSessionsOf logs every session of user out (root's, when root login
// is turned off). It returns how many it ended.
func (s *Service) EndSessionsOf(user string) int {
	return s.Tickets.RevokeUser(user, "")
}

// IsRootUser looks the user up in the system database.
func IsRootUser(username string) bool {
	u, err := user.Lookup(username)
	return err == nil && u.Uid == "0"
}

// Register adds the auth methods to srv.
func (s *Service) Register(srv *rpc.Server) {
	rpc.Register(srv, protocol.MethodAuthStatus, s.status)
	rpc.Register(srv, protocol.MethodAuthLogin, s.login)
	rpc.Register(srv, protocol.MethodAuthLogout, s.logout)
	rpc.Register(srv, protocol.MethodAuthReauth, s.reauth)
	rpc.Register(srv, protocol.MethodAuthSession, s.session)
	rpc.Register(srv, protocol.MethodAuthRevoke, s.revoke)
	rpc.Register(srv, protocol.MethodAccountPasswordChange, s.passwordChange)
	rpc.Register(srv, protocol.MethodAccountPasswordSet, s.passwordSet)
	rpc.Register(srv, protocol.MethodTotpStatus, s.totpStatus)
	rpc.Register(srv, protocol.MethodTotpEnrollStart, s.totpEnrollStart)
	rpc.Register(srv, protocol.MethodTotpEnrollConfirm, s.totpEnrollConfirm)
	rpc.Register(srv, protocol.MethodTotpDisable, s.totpDisable)
	rpc.Register(srv, protocol.MethodTotpReset, s.totpReset)
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

func (s *Service) status(context.Context, rpc.Caller, rpc.NoParams) (protocol.AuthStatusResult, error) {
	return protocol.AuthStatusResult{Claimed: s.Claim.Claimed(), SetupMode: s.Claim.SetupMode()}, nil
}

// EndSetup leaves setup mode (an admin account now exists) and logs out
// root's setup sessions. It is safe to call when not in setup mode.
func (s *Service) EndSetup(user, reason string) {
	ended, err := s.Claim.EndSetup()
	if !ended && err == nil {
		return
	}
	revoked := s.Tickets.RevokeSetupOnly()
	event := audit.Event{Action: "setup.end", User: user, OK: err == nil,
		Detail: fmt.Sprintf("%s; %d setup session(s) logged out", reason, revoked)}
	if err != nil {
		event.Detail += "; " + err.Error()
	}
	s.Audit.Record(event)
}

var errLogin = rpc.Errorf(protocol.RpcErrorCodeUnauthenticated, "Wrong username or password.")

func (s *Service) login(ctx context.Context, _ rpc.Caller, p protocol.AuthLoginParams) (protocol.AuthLoginResult, error) {
	if err := validateLogin(p); err != nil {
		return protocol.AuthLoginResult{}, err
	}
	event := audit.Event{Action: "login", User: p.Username, RemoteIP: p.RemoteIp}

	if s.Limiter.Blocked(p.Username) {
		event.Detail = "rate limited"
		s.Audit.Record(event)
		return protocol.AuthLoginResult{}, rpc.Errorf(protocol.RpcErrorCodeRateLimited, "Too many failed attempts. Try again later.")
	}

	claimed := s.Claim.Claimed()
	isRoot := s.IsRoot(p.Username)
	allowRoot := s.rootAllowed()
	// Root is refused before PAM runs, so the web login can't be used to
	// guess root's password. The one exception is setup mode: a fresh
	// server has no other account yet, so root may log in with the claim
	// token, but only to create one (setupOnly).
	setupOnly := isRoot && !allowRoot && s.Claim.SetupMode()
	if isRoot && !allowRoot && !setupOnly {
		event.Detail = "root login disabled"
		s.Audit.Record(event)
		return protocol.AuthLoginResult{}, rpc.Errorf(protocol.RpcErrorCodeForbidden, "Root login to the panel is turned off. Log in as an admin user (in the sudo group), or turn it back on over SSH: sudo panelctl allow-root on")
	}
	if !claimed || setupOnly {
		if err := s.checkClaimToken(p, event); err != nil {
			return protocol.AuthLoginResult{}, err
		}
	}

	if err := s.Passwords.Check(ctx, p.Username, p.Password, p.RemoteIp); err != nil {
		return protocol.AuthLoginResult{}, s.passwordFailed(event, err)
	}

	// Root's setup session never has two-step login: root can't enrol.
	if !setupOnly {
		if err := s.checkSecondStep(p, event); err != nil {
			return protocol.AuthLoginResult{}, err
		}
	}

	groups, err := s.Groups(p.Username)
	if err != nil {
		return protocol.AuthLoginResult{}, err
	}
	role := resolveRole(p.Username, groups, s.AdminGroups)
	if !claimed {
		if err := s.Claim.MarkClaimed(); err != nil {
			return protocol.AuthLoginResult{}, err
		}
		s.Audit.Record(audit.Event{Action: "claim", User: p.Username, RemoteIP: p.RemoteIp, OK: true})
	}

	if role == protocol.AuthRoleAdmin && !isRoot {
		// An admin account exists and works: setup is over.
		s.EndSetup(p.Username, "an admin logged in")
	}

	s.Limiter.Reset(p.Username)
	ticket, t, err := s.Tickets.Issue(p.Username, role, setupOnly)
	if err != nil {
		return protocol.AuthLoginResult{}, err
	}
	if !setupOnly && s.hasSecondStep(p.Username) {
		s.Tickets.SecondStepPassed(ticket)
	}
	event.OK, event.Detail = true, "role="+string(role)
	if setupOnly {
		event.Detail += " setup-only"
	}
	s.Audit.Record(event)
	return protocol.AuthLoginResult{
		Ticket: ticket, User: t.User, Role: t.Role, ExpiresAt: t.ExpiresAt().UTC(), SetupOnly: t.SetupOnly,
	}, nil
}

func (s *Service) checkClaimToken(p protocol.AuthLoginParams, event audit.Event) error {
	if s.Limiter.Blocked(claimLimiterKey) {
		event.Detail = "claim rate limited"
		s.Audit.Record(event)
		return rpc.Errorf(protocol.RpcErrorCodeRateLimited, "Too many wrong claim tokens. Try again later.")
	}
	if p.ClaimToken == nil || !s.Claim.Verify(*p.ClaimToken) {
		if p.ClaimToken != nil {
			s.Limiter.Fail(claimLimiterKey)
		}
		event.Detail = "claim token missing or wrong"
		s.Audit.Record(event)
		return rpc.Errorf(protocol.RpcErrorCodeClaimRequired, "Enter the claim token the installer printed.")
	}
	return nil
}

func (s *Service) passwordFailed(event audit.Event, err error) error {
	if errors.Is(err, ErrBadCredentials) {
		s.Limiter.Fail(event.User)
		event.Detail = "bad credentials"
		s.Audit.Record(event)
		return errLogin
	}
	event.Detail = "password check error"
	s.Audit.Record(event)
	return err
}

func (s *Service) logout(_ context.Context, c rpc.Caller, _ rpc.NoParams) (rpc.Empty, error) {
	s.Tickets.Revoke(c.Ticket)
	s.Audit.Record(audit.Event{Action: "logout", User: c.User, OK: true})
	return rpc.Empty{}, nil
}

func (s *Service) reauth(ctx context.Context, c rpc.Caller, p protocol.AuthReauthParams) (protocol.AuthReauthResult, error) {
	event := audit.Event{Action: "reauth", User: c.User}
	if len(p.Password) == 0 || len(p.Password) > 1024 {
		return protocol.AuthReauthResult{}, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "password must be 1-1024 characters")
	}
	if s.Limiter.Blocked(c.User) {
		event.Detail = "rate limited"
		s.Audit.Record(event)
		return protocol.AuthReauthResult{}, rpc.Errorf(protocol.RpcErrorCodeRateLimited, "Too many failed attempts. Try again later.")
	}
	if err := s.Passwords.Check(ctx, c.User, p.Password, ""); err != nil {
		if errors.Is(err, ErrBadCredentials) {
			s.Limiter.Fail(c.User)
			event.Detail = "bad credentials"
			s.Audit.Record(event)
			// bad_request, not unauthenticated: the API turns unauthenticated
			// into "logged out", so a typo in the password dialog ended the
			// session. The session is fine; only this password was wrong.
			return protocol.AuthReauthResult{}, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "Wrong password.")
		}
		return protocol.AuthReauthResult{}, err
	}
	at, ok := s.Tickets.Reauthenticated(c.Ticket)
	if !ok {
		return protocol.AuthReauthResult{}, rpc.Errorf(protocol.RpcErrorCodeUnauthenticated, "not logged in")
	}
	s.Limiter.Reset(c.User)
	event.OK = true
	s.Audit.Record(event)
	return protocol.AuthReauthResult{ReauthenticatedAt: at.UTC()}, nil
}

// revoke ends another session (Settings › Sessions). People may end their
// own sessions; admins anyone's.
func (s *Service) revoke(_ context.Context, c rpc.Caller, p protocol.AuthRevokeParams) (protocol.AuthRevokeResult, error) {
	t, ok := s.Tickets.Get(p.Ticket)
	if !ok {
		return protocol.AuthRevokeResult{Revoked: false}, nil
	}
	if t.User != c.User && c.Role != protocol.RoleAdmin {
		return protocol.AuthRevokeResult{}, rpc.Errorf(protocol.RpcErrorCodeForbidden, "Only an admin can end someone else's session.")
	}
	s.Tickets.Revoke(p.Ticket)
	s.Audit.Record(audit.Event{Action: "session.revoke", User: c.User, OK: true, Detail: "session of " + t.User})
	return protocol.AuthRevokeResult{Revoked: true}, nil
}

func (s *Service) session(_ context.Context, c rpc.Caller, _ rpc.NoParams) (protocol.AuthSessionResult, error) {
	t, ok := s.Tickets.Get(c.Ticket)
	if !ok {
		return protocol.AuthSessionResult{}, rpc.Errorf(protocol.RpcErrorCodeUnauthenticated, "not logged in")
	}
	return protocol.AuthSessionResult{
		User: t.User, Role: t.Role, ExpiresAt: t.ExpiresAt().UTC(), LastAuthAt: t.LastAuthAt.UTC(), SetupOnly: t.SetupOnly,
	}, nil
}

func validateLogin(p protocol.AuthLoginParams) error {
	if !usernamePattern.MatchString(p.Username) {
		return errLogin
	}
	if len(p.Password) == 0 || len(p.Password) > 1024 {
		return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "password must be 1-1024 characters")
	}
	if _, err := netip.ParseAddr(p.RemoteIp); err != nil {
		return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "remoteIp must be an IP address")
	}
	if p.TotpCode != nil && len(*p.TotpCode) > 32 {
		return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "totpCode is too long")
	}
	if p.ClaimToken != nil && len(*p.ClaimToken) > 128 {
		return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "claimToken is too long")
	}
	return nil
}

// AuditCalls returns an rpc.Server OnCall hook that audits admin and
// destructive calls.
func AuditCalls(l *audit.Logger) func(rpc.CallRecord) {
	return func(r rpc.CallRecord) {
		e := audit.Event{Action: r.Method, User: r.Caller.User, OK: r.Err == nil, Time: time.Now().UTC()}
		if r.Err != nil {
			e.Detail = r.Err.Error()
		}
		l.Record(e)
	}
}
