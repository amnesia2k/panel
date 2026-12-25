package access

import (
	"strings"
	"testing"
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
