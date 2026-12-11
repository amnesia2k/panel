//go:build linux && cgo

package auth

import (
	"context"
	"errors"
	"sync"

	"github.com/msteinert/pam/v2"
)

// PAM checks passwords through the system's PAM stack, using the service
// file /etc/pam.d/<Service> written by the installer (common-auth +
// common-account), so the panel honours whatever the server already enforces
// (faillock, expired accounts, LDAP).
type PAM struct {
	Service string
	// PAM modules are not guaranteed to be thread-safe, so checks run one at
	// a time. Logins are rare; this costs nothing in practice.
	mu sync.Mutex
}

// Check implements PasswordChecker.
func (p *PAM) Check(ctx context.Context, user, password, remoteIP string) error {
	done := make(chan error, 1)
	go func() {
		p.mu.Lock()
		defer p.mu.Unlock()
		done <- p.check(user, password, remoteIP)
	}()
	// A PAM call can't be cancelled; on timeout the caller gets an error and
	// the goroutine finishes on its own.
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (p *PAM) check(user, password, remoteIP string) error {
	tx, err := pam.StartFunc(p.Service, user, func(style pam.Style, _ string) (string, error) {
		switch style {
		case pam.PromptEchoOff:
			return password, nil
		case pam.PromptEchoOn:
			return user, nil
		case pam.ErrorMsg, pam.TextInfo:
			return "", nil
		default:
			return "", errors.New("unsupported PAM prompt")
		}
	})
	if err != nil {
		return err
	}
	defer func() { _ = tx.End() }()
	// PAM_RHOST lets pam_faillock and the system auth log see where the
	// attempt came from.
	if remoteIP != "" {
		if err := tx.SetItem(pam.Rhost, remoteIP); err != nil {
			return err
		}
	}
	if err := tx.Authenticate(pam.Silent | pam.DisallowNullAuthtok); err != nil {
		return ErrBadCredentials
	}
	// Account checks: expired, locked or not-yet-valid accounts are refused
	// even with the right password.
	if err := tx.AcctMgmt(pam.Silent | pam.DisallowNullAuthtok); err != nil {
		return ErrBadCredentials
	}
	return nil
}
