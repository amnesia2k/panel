package auth

import (
	"context"
	"errors"
	"fmt"
	"os/user"
	"strconv"
	"unicode"

	"panel/helper/internal/audit"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// Password limits, the same as the admin-user recipe's (recipes/inputs.go):
// 10 is above NIST 800-63B's floor of 8, 128 keeps chpasswd and PAM well
// inside their buffers.
const (
	minNewPassword = 10
	maxNewPassword = 128
	// People's accounts on Debian and Ubuntu (adduser.conf FIRST_UID/LAST_UID).
	firstPersonUID = 1000
	lastPersonUID  = 59999
)

// IsPersonAccount reports whether name is a person's account: not root, not
// a system account a service runs as.
func IsPersonAccount(name string) bool {
	u, err := user.Lookup(name)
	if err != nil {
		return false
	}
	uid, err := strconv.Atoi(u.Uid)
	return err == nil && uid >= firstPersonUID && uid <= lastPersonUID
}

func validateNewPassword(pw string) error {
	if n := len([]rune(pw)); n < minNewPassword || n > maxNewPassword {
		return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "The new password must be %d to %d characters.", minNewPassword, maxNewPassword)
	}
	for _, r := range pw {
		// A newline would end chpasswd's "user:password" line early.
		if unicode.IsControl(r) {
			return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "The new password can't contain control characters such as a line break.")
		}
	}
	return nil
}

// passwordChange is "Change your password": the current one is checked
// first, so an unattended open tab can't take the account over.
func (s *Service) passwordChange(ctx context.Context, c rpc.Caller, p protocol.AccountPasswordChangeParams) (protocol.AccountPasswordResult, error) {
	if err := s.refuseSetupOrRoot(c); err != nil {
		return protocol.AccountPasswordResult{}, err
	}
	if err := validateNewPassword(p.NewPassword); err != nil {
		return protocol.AccountPasswordResult{}, err
	}
	if p.NewPassword == p.CurrentPassword {
		return protocol.AccountPasswordResult{}, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "The new password is the same as the current one.")
	}
	event := audit.Event{Action: "account.passwordChange", User: c.User}
	if s.Limiter.Blocked(c.User) {
		event.Detail = "rate limited"
		s.Audit.Record(event)
		return protocol.AccountPasswordResult{}, rpc.Errorf(protocol.RpcErrorCodeRateLimited, "Too many failed attempts. Try again later.")
	}
	if err := s.Passwords.Check(ctx, c.User, p.CurrentPassword, ""); err != nil {
		if errors.Is(err, ErrBadCredentials) {
			s.Limiter.Fail(c.User)
			event.Detail = "wrong current password"
			s.Audit.Record(event)
			// bad_request, not unauthenticated: the session is fine, and the
			// web app treats unauthenticated as "logged out".
			return protocol.AccountPasswordResult{}, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "The current password is wrong.")
		}
		return protocol.AccountPasswordResult{}, err
	}
	s.Limiter.Reset(c.User)
	return s.setPassword(ctx, c, c.User, p.NewPassword, event)
}

// passwordSet is an admin setting another person's password (they forgot
// it). Root and service accounts are refused: root's password is the way in
// over the console when everything else fails, and is not the panel's to set.
func (s *Service) passwordSet(ctx context.Context, c rpc.Caller, p protocol.AccountPasswordSetParams) (protocol.AccountPasswordResult, error) {
	if err := s.refuseSetupOrRoot(c); err != nil {
		return protocol.AccountPasswordResult{}, err
	}
	if !usernamePattern.MatchString(p.User) {
		return protocol.AccountPasswordResult{}, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "user must be a Linux user name")
	}
	if err := validateNewPassword(p.NewPassword); err != nil {
		return protocol.AccountPasswordResult{}, err
	}
	if s.IsRoot(p.User) || !s.IsPerson(p.User) {
		return protocol.AccountPasswordResult{}, rpc.Errorf(protocol.RpcErrorCodeForbidden, "%s isn't a person's account. The panel only sets passwords of people's accounts, never root's or a service's.", p.User)
	}
	event := audit.Event{Action: "account.passwordSet", User: c.User}
	return s.setPassword(ctx, c, p.User, p.NewPassword, event)
}

func (s *Service) setPassword(ctx context.Context, c rpc.Caller, target, password string, event audit.Event) (protocol.AccountPasswordResult, error) {
	if err := s.SetPassword(ctx, target, password); err != nil {
		event.Detail = "chpasswd failed for " + target
		s.Audit.Record(event)
		return protocol.AccountPasswordResult{}, rpc.Errorf(protocol.RpcErrorCodeConflict, "The server refused the new password (chpasswd failed). It may break a password rule set on this server.")
	}
	// Anyone who knew the old password and is logged in somewhere is out.
	// The caller's own session stays when it changed its own password.
	keep := ""
	if target == c.User {
		keep = c.Ticket
	}
	n := s.Tickets.RevokeUser(target, keep)
	event.OK, event.Detail = true, fmt.Sprintf("password of %s changed; %d other session(s) logged out", target, n)
	s.Audit.Record(event)
	return protocol.AccountPasswordResult{Changed: true, LoggedOut: n}, nil
}
