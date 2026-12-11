package auth

import (
	"context"
	"errors"
)

// ErrBadCredentials means the password check failed. It deliberately does
// not say whether the user exists.
var ErrBadCredentials = errors.New("wrong username or password")

// ErrUnavailable means this build cannot check passwords (no PAM).
var ErrUnavailable = errors.New("password checks are unavailable in this build")

// PasswordChecker verifies a system user's password. The PAM implementation
// is the only one used in production; tests use a fake.
type PasswordChecker interface {
	Check(ctx context.Context, user, password, remoteIP string) error
}
