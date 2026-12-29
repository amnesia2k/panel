package recipes

import (
	"context"
	"os"
	"strings"
)

// shadowPath holds the password hashes; only root reads it.
const shadowPath = "/etc/shadow"

// PasswordUsable reports whether user has a password PAM can log in with:
// a hash that is neither empty nor locked (`passwd -S` shows P). The
// installer's has_password makes the same test for setup mode, so Ubuntu's
// key-only "ubuntu" sudoer doesn't count as someone who can log in.
func (p SystemProber) PasswordUsable(_ context.Context, user string) (bool, error) {
	data, err := os.ReadFile(p.Root + shadowPath)
	if err != nil {
		return false, err
	}
	return ShadowPasswordUsable(data, user), nil
}

// ShadowPasswordUsable reads one account's hash from /etc/shadow's text.
// A hash starting with ! or * is locked (passwd -l, or never set); an
// empty one means no password, which PAM refuses without nullok.
func ShadowPasswordUsable(shadow []byte, user string) bool {
	for _, line := range strings.Split(string(shadow), "\n") {
		name, rest, ok := strings.Cut(line, ":")
		if !ok || name != user {
			continue
		}
		hash, _, _ := strings.Cut(rest, ":")
		return hash != "" && !strings.HasPrefix(hash, "!") && !strings.HasPrefix(hash, "*")
	}
	return false
}
