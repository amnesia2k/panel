package access

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"panel/helper/internal/audit"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

const installed = `[server]
port = 8443

[access]
# Only these IPs/CIDRs may reach the panel at all, e.g. ["203.0.113.7", "10.0.0.0/8"].
ip_allowlist = []

[updates]
check = true
`

func TestSetAllowlistKeepsTheRest(t *testing.T) {
	got, err := SetAllowlist(installed, []string{"203.0.113.7", "10.0.0.0/8"})
	if err != nil {
		t.Fatal(err)
	}
	want := strings.Replace(installed, "ip_allowlist = []", `ip_allowlist = ["203.0.113.7", "10.0.0.0/8"]`, 1)
	if got != want {
		t.Fatalf("got\n%s", got)
	}
}

func TestSetAllowlistMultiLineAndMissing(t *testing.T) {
	multi := "[access]\nip_allowlist = [\n  \"1.2.3.4\",\n  \"5.6.7.8\",\n]\n[updates]\ncheck = false\n"
	got, err := SetAllowlist(multi, nil)
	if err != nil || got != "[access]\nip_allowlist = []\n[updates]\ncheck = false\n" {
		t.Fatalf("multi: %q %v", got, err)
	}
	noKey := "[access]\n\n[updates]\ncheck = false\n"
	if got, err := SetAllowlist(noKey, []string{"1.2.3.4"}); err != nil || !strings.HasPrefix(got, "[access]\nip_allowlist = [\"1.2.3.4\"]\n") {
		t.Fatalf("no key: %q %v", got, err)
	}
	noTable := "[server]\nport = 1\n"
	if got, err := SetAllowlist(noTable, []string{"1.2.3.4"}); err != nil || !strings.HasSuffix(got, "[access]\nip_allowlist = [\"1.2.3.4\"]\n") {
		t.Fatalf("no table: %q %v", got, err)
	}
	// An ip_allowlist under another table is left alone.
	other := "[other]\nip_allowlist = [\"9.9.9.9\"]\n[access]\nip_allowlist = []\n"
	if got, _ := SetAllowlist(other, []string{"1.2.3.4"}); !strings.Contains(got, "[other]\nip_allowlist = [\"9.9.9.9\"]") {
		t.Fatalf("other: %q", got)
	}
}

func TestNormalizeAndLockout(t *testing.T) {
	got, err := Normalize([]string{" 203.0.113.9/24 ", "::ffff:10.0.0.1", "2001:db8::1/32", "203.0.113.0/24"})
	if err != nil || strings.Join(got, ",") != "203.0.113.0/24,10.0.0.1,2001:db8::/32" {
		t.Fatalf("normalize: %v %v", got, err)
	}
	if _, err := Normalize([]string{"example.com"}); err == nil {
		t.Fatal("a host name is refused")
	}
	if err := CheckLockout(got, "203.0.113.50"); err != nil {
		t.Fatal(err)
	}
	if err := CheckLockout(got, "::ffff:10.0.0.1"); err != nil {
		t.Fatal("an IPv4-mapped address counts as IPv4:", err)
	}
	if err := CheckLockout(got, "198.51.100.1"); err == nil {
		t.Fatal("a list without the caller is refused")
	}
	if err := CheckLockout(nil, "198.51.100.1"); err != nil {
		t.Fatal("an empty list locks nobody out")
	}
}

func TestSetAllowRootKeepsTheRest(t *testing.T) {
	file := "[auth]\n# Root may log in.\nallow_root = false\nadmin_groups = [\"sudo\"]\n\n[access]\nip_allowlist = []\n"
	got, err := SetAllowRoot(file, true)
	if err != nil || got != strings.Replace(file, "allow_root = false", "allow_root = true", 1) {
		t.Fatalf("got %q %v", got, err)
	}
	if got, err := SetAllowRoot("[auth]\nadmin_groups = [\"sudo\"]\n[access]\n", false); err != nil || !strings.HasPrefix(got, "[auth]\nallow_root = false\nadmin_groups") {
		t.Fatalf("no key: %q %v", got, err)
	}
	if got, err := SetAllowRoot("[server]\nport = 1\n", false); err != nil || !strings.HasSuffix(got, "[auth]\nallow_root = false\n") {
		t.Fatalf("no table: %q %v", got, err)
	}
	// An allow_root under another table is left alone.
	other := "[other]\nallow_root = true\n[auth]\nallow_root = true\n"
	if got, _ := SetAllowRoot(other, false); got != "[other]\nallow_root = true\n[auth]\nallow_root = false\n" {
		t.Fatalf("other: %q", got)
	}
}

type fakeAccounts struct {
	admins   []string
	password map[string]bool
}

func (f fakeAccounts) AdminUsers(context.Context) ([]string, error) { return f.admins, nil }
func (f fakeAccounts) PasswordUsable(_ context.Context, u string) (bool, error) {
	return f.password[u], nil
}

func rootLoginService(t *testing.T, admins []string) (*Service, string, *bool, *[]audit.Event) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "config.toml")
	if err := os.WriteFile(path, []byte("[auth]\nallow_root = true\n"), 0o640); err != nil {
		t.Fatal(err)
	}
	live := true
	var events []audit.Event
	accounts := fakeAccounts{admins: admins, password: map[string]bool{"alice": true}}
	s := &Service{
		ConfigPath: path, Record: func(e audit.Event) { events = append(events, e) },
		SetAllowRoot:  func(allow bool) { live = allow },
		EndSessionsOf: func(user string) int { return map[string]int{"root": 2}[user] },
		LoginAdmins:   func(ctx context.Context) ([]string, error) { return LoginAdmins(ctx, accounts) },
	}
	return s, path, &live, &events
}

func TestRootLoginOffNeedsAnotherAdminWhoCanLogIn(t *testing.T) {
	// ubuntu is in sudo but has no password (key-only), so it doesn't count.
	s, path, live, _ := rootLoginService(t, []string{"ubuntu"})
	_, err := s.rootLogin(context.Background(), rpc.Caller{User: "root"}, protocol.AccessRootLoginParams{Allow: false})
	var rpcErr *rpc.Error
	if !errors.As(err, &rpcErr) || rpcErr.Code != protocol.RpcErrorCodeConflict {
		t.Fatalf("want a conflict, got %v", err)
	}
	if b, _ := os.ReadFile(path); !strings.Contains(string(b), "allow_root = true") || !*live {
		t.Fatal("a refused change leaves the file and the live policy alone")
	}
}

func TestRootLoginOffWritesSwapsAndEndsRootSessions(t *testing.T) {
	s, path, live, events := rootLoginService(t, []string{"alice", "ubuntu"})
	res, err := s.rootLogin(context.Background(), rpc.Caller{User: "alice"}, protocol.AccessRootLoginParams{Allow: false})
	if err != nil || res.AllowRoot || res.EndedSessions != 2 {
		t.Fatalf("%+v %v", res, err)
	}
	if b, _ := os.ReadFile(path); string(b) != "[auth]\nallow_root = false\n" || *live {
		t.Fatalf("file %q live %v", b, *live)
	}
	if len(*events) != 1 || !(*events)[0].OK || !strings.Contains((*events)[0].Detail, "2 root session(s) ended") {
		t.Fatalf("audit: %+v", *events)
	}
	res, err = s.rootLogin(context.Background(), rpc.Caller{User: "alice"}, protocol.AccessRootLoginParams{Allow: true})
	if err != nil || !res.AllowRoot || res.EndedSessions != 0 || !*live {
		t.Fatalf("back on: %+v %v", res, err)
	}
}
