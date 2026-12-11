//go:build !(linux && cgo)

package auth

import "context"

// PAM is unavailable off Linux or without cgo; every check fails closed.
type PAM struct {
	Service string
}

// Check implements PasswordChecker.
func (p *PAM) Check(context.Context, string, string, string) error {
	return ErrUnavailable
}
