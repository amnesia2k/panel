package terminal

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"

	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

const (
	// settingsFile lives in the helper's state folder; no file means the
	// terminal is off, which is how a fresh install starts.
	settingsFile = "terminal.json"
	// DefaultIdleMinutes closes a terminal nobody has typed into for this
	// long, like the panel session's own idle limit.
	DefaultIdleMinutes = 30
	minIdleMinutes     = 5
	// maxIdleMinutes can't be more: the panel login behind the terminal
	// ends after 30 minutes without use anyway.
	maxIdleMinutes = 30
	maxAccounts    = 64
)

var accountName = regexp.MustCompile(`^[a-z_][a-z0-9_-]{0,30}\$?$`)

// DefaultSettings is a fresh install: off, and admins only once it's on.
func DefaultSettings() protocol.TerminalSettings {
	return protocol.TerminalSettings{Enabled: false, Admins: true, Accounts: []string{}, IdleMinutes: DefaultIdleMinutes, Recording: false}
}

// validateSettings checks and tidies settings before they're saved.
func validateSettings(in protocol.TerminalSettings) (protocol.TerminalSettings, error) {
	if in.IdleMinutes < minIdleMinutes || in.IdleMinutes > maxIdleMinutes {
		return in, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "Close after must be between %d and %d minutes without typing.", minIdleMinutes, maxIdleMinutes)
	}
	if len(in.Accounts) > maxAccounts {
		return in, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "At most %d accounts can be listed.", maxAccounts)
	}
	accounts := []string{}
	for _, a := range in.Accounts {
		if !accountName.MatchString(a) {
			return in, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%q isn't an account name.", truncate(a, 40))
		}
		if a == "root" {
			return in, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "root isn't listed: admins open root shells with the Root shell button.")
		}
		if !slices.Contains(accounts, a) {
			accounts = append(accounts, a)
		}
	}
	slices.Sort(accounts)
	in.Accounts = accounts
	return in, nil
}

func truncate(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}

func (s *Service) loadSettings() (protocol.TerminalSettings, error) {
	data, err := os.ReadFile(filepath.Join(s.StateDir, settingsFile))
	if errors.Is(err, fs.ErrNotExist) {
		return DefaultSettings(), nil
	}
	if err != nil {
		return protocol.TerminalSettings{}, err
	}
	out := DefaultSettings()
	if err := json.Unmarshal(data, &out); err != nil {
		return protocol.TerminalSettings{}, fmt.Errorf("read %s: %w", settingsFile, err)
	}
	if out.Accounts == nil {
		out.Accounts = []string{}
	}
	if out.IdleMinutes < minIdleMinutes || out.IdleMinutes > maxIdleMinutes {
		out.IdleMinutes = DefaultIdleMinutes
	}
	return out, nil
}

func (s *Service) saveSettings(v protocol.TerminalSettings) error {
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(s.StateDir, ".terminal.json-*")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(tmp.Name()) }()
	if _, err := tmp.Write(append(data, '\n')); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Chmod(tmp.Name(), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), filepath.Join(s.StateDir, settingsFile))
}

// mayUse says whether a caller may open a terminal, and why not.
func mayUse(set protocol.TerminalSettings, user string, role protocol.Role) (bool, string) {
	if !set.Enabled {
		return false, "The browser terminal is off. An admin can turn it on in Settings › Access."
	}
	if role == protocol.RoleAdmin {
		if set.Admins {
			return true, ""
		}
		if slices.Contains(set.Accounts, user) {
			return true, ""
		}
		return false, "The browser terminal is on for some accounts, not admins. Change it in Settings › Access."
	}
	if slices.Contains(set.Accounts, user) {
		return true, ""
	}
	return false, "Your account isn't allowed to use the browser terminal. Ask an admin to add it in Settings › Access."
}
