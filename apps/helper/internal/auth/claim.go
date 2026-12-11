package auth

import (
	"crypto/subtle"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

const (
	claimTokenFile = "claim-token"
	claimedFile    = "claimed"
)

// Claim tracks first-login ownership. The installer writes a random token
// to <stateDir>/claim-token (root, 0600). Until someone logs in with it, the
// panel is unclaimed and every login must present the token, so a stranger
// who finds a fresh install can't take it over. The check lives in the
// helper so a compromised API can't skip it.
type Claim struct {
	StateDir string
}

// Claimed reports whether the panel has been claimed.
func (c Claim) Claimed() bool {
	_, err := os.Stat(filepath.Join(c.StateDir, claimedFile))
	return err == nil
}

// Verify compares a presented token with the stored one in constant time.
func (c Claim) Verify(token string) bool {
	// #nosec G304 -- fixed file name under the configured state directory.
	want, err := os.ReadFile(filepath.Join(c.StateDir, claimTokenFile))
	if err != nil {
		return false
	}
	w := strings.TrimSpace(string(want))
	return w != "" && subtle.ConstantTimeCompare([]byte(w), []byte(token)) == 1
}

// MarkClaimed records the claim and deletes the token so it can't be reused.
func (c Claim) MarkClaimed() error {
	// #nosec G306 -- an empty marker; its presence is the whole signal.
	if err := os.WriteFile(filepath.Join(c.StateDir, claimedFile), nil, 0o644); err != nil {
		return err
	}
	err := os.Remove(filepath.Join(c.StateDir, claimTokenFile))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	return err
}
