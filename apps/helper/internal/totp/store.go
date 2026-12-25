package totp

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sync"
	"time"
)

// accountPattern is the Linux user name shape; anything else never becomes
// a file name.
var accountPattern = regexp.MustCompile(`^[a-z_][a-z0-9_-]{0,31}$`)

// Record is one account's two-step login, as kept on disk.
type Record struct {
	Secret    string    `json:"secret"`
	EnabledAt time.Time `json:"enabledAt"`
	// Recovery holds the SHA-256 of each unused recovery code.
	Recovery []string `json:"recovery"`
	// LastStep is the step of the last code accepted, so it can't be used again.
	LastStep int64 `json:"lastStep"`
}

// Store keeps one root-only file per account in Dir (0700). The API never
// sees a secret after enrolment: the helper alone checks codes.
type Store struct {
	Dir string
	mu  sync.Mutex
}

func (s *Store) path(user string) (string, error) {
	if !accountPattern.MatchString(user) {
		return "", fmt.Errorf("totp: %q is not an account name", user)
	}
	return filepath.Join(s.Dir, user+".json"), nil
}

// Get returns the account's record, or nil when two-step login is off.
func (s *Store) Get(user string) (*Record, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.getLocked(user)
}

func (s *Store) getLocked(user string) (*Record, error) {
	p, err := s.path(user)
	if err != nil {
		return nil, err
	}
	// #nosec G304 -- the name is checked against the account pattern above.
	data, err := os.ReadFile(p)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var r Record
	if err := json.Unmarshal(data, &r); err != nil {
		return nil, fmt.Errorf("totp record for %s: %w", user, err)
	}
	return &r, nil
}

// Put writes the record atomically (a crash leaves the old file or the new
// one, never half of either).
func (s *Store) Put(user string, r Record) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.putLocked(user, r)
}

func (s *Store) putLocked(user string, r Record) error {
	p, err := s.path(user)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(s.Dir, 0o700); err != nil {
		return err
	}
	data, err := json.Marshal(r)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(s.Dir, "."+user+"-*")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(tmp.Name()) }()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), p)
}

// Delete turns two-step login off. It reports whether it was on.
func (s *Store) Delete(user string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, err := s.path(user)
	if err != nil {
		return false, err
	}
	err = os.Remove(p)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	return err == nil, err
}

// ErrNotEnabled means the account has no two-step login.
var ErrNotEnabled = errors.New("two-step login is off for this account")

// Check verifies an app code or a recovery code and records its use: the
// step moves forward, or the recovery code is struck off. It returns
// whether a recovery code was used.
func (s *Store) Check(user, code string, now time.Time) (ok bool, usedRecovery bool, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, err := s.getLocked(user)
	if err != nil {
		return false, false, err
	}
	if r == nil {
		return false, false, ErrNotEnabled
	}
	if IsCodeShaped(code) {
		step, ok := Verify(r.Secret, code, now, r.LastStep)
		if !ok {
			return false, false, nil
		}
		r.LastStep = step
		return true, false, s.putLocked(user, *r)
	}
	hash := HashRecovery(code)
	i := slices.Index(r.Recovery, hash)
	if i < 0 {
		return false, false, nil
	}
	r.Recovery = slices.Delete(r.Recovery, i, i+1)
	return true, true, s.putLocked(user, *r)
}
