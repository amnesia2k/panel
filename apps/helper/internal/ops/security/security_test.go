package security

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

const journal = `Invalid user admin from 203.0.113.9 port 50122
Failed password for invalid user admin from 203.0.113.9 port 50122 ssh2
Failed password for root from 198.51.100.7 port 4022 ssh2
Failed password for root from 198.51.100.7 port 4023 ssh2
Accepted publickey for alice from 192.0.2.1 port 1 ssh2
Failed password for root from 203.0.113.9 port 50200 ssh2
Connection closed by 192.0.2.44 port 1 [preauth]
`

func TestParseFailures(t *testing.T) {
	n, top := ParseFailures([]byte(journal))
	if n != 4 {
		t.Errorf("failed logins: %d, want 4", n)
	}
	want := []protocol.SecuritySshSource{{Address: "198.51.100.7", Count: 2}, {Address: "203.0.113.9", Count: 2}}
	if !slices.Equal(top, want) {
		t.Errorf("top: %+v", top)
	}
}

func TestParsers(t *testing.T) {
	if !PasswordLogin([]byte("port 22\npasswordauthentication yes\n")) || PasswordLogin([]byte("passwordauthentication no\nkbdinteractiveauthentication no\n")) {
		t.Error("password login")
	}
	status := "Status for the jail: sshd\n|- Filter\n`- Actions\n   |- Currently banned:\t2\n   `- Banned IP list:\t203.0.113.9 198.51.100.7\n"
	if got := ParseBanned([]byte(status)); !slices.Equal(got, []string{"203.0.113.9", "198.51.100.7"}) {
		t.Errorf("banned: %v", got)
	}
}

func TestSSHWithoutFail2ban(t *testing.T) {
	s := &Service{Root: t.TempDir(), Run: func(_ context.Context, path string, _ ...string) ([]byte, error) {
		switch path {
		case journalctlBin:
			return []byte(journal), nil
		case sshdBin:
			return []byte("passwordauthentication yes\n"), nil
		}
		return nil, errors.New("not running")
	}}
	res, err := s.SSH(context.Background(), rpc.Caller{}, rpc.NoParams{})
	if err != nil || res.FailedLogins != 4 || !res.PasswordLogin || res.Fail2Ban != protocol.SecuritySshResultFail2BanMissing {
		t.Fatalf("%+v %v", res, err)
	}
	// Installed but stopped.
	bin := filepath.Join(s.Root, fail2banBin)
	if err := os.MkdirAll(filepath.Dir(bin), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(bin, nil, 0o755); err != nil {
		t.Fatal(err)
	}
	if res, _ := s.SSH(context.Background(), rpc.Caller{}, rpc.NoParams{}); res.Fail2Ban != protocol.SecuritySshResultFail2BanStopped {
		t.Fatalf("stopped: %+v", res)
	}
}
