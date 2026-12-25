package totp

import (
	"strings"
	"testing"
	"time"
)

// rfcSecret is RFC 6238's SHA-1 test key "12345678901234567890" in base32.
const rfcSecret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"

func TestCodeMatchesRFC6238(t *testing.T) {
	// RFC 6238 appendix B, last six digits of the 8-digit values.
	for unix, want := range map[int64]string{59: "287082", 1111111109: "081804", 1234567890: "005924", 2000000000: "279037"} {
		got, err := Code(rfcSecret, Step(time.Unix(unix, 0)))
		if err != nil || got != want {
			t.Errorf("t=%d: got %q, %v; want %q", unix, got, err, want)
		}
	}
}

func TestVerifyAllowsSkewAndRefusesReplay(t *testing.T) {
	now := time.Unix(1111111109, 0)
	prev, _ := Code(rfcSecret, Step(now)-1)
	step, ok := Verify(rfcSecret, prev, now, 0)
	if !ok || step != Step(now)-1 {
		t.Fatalf("a code one step old should pass: %v %d", ok, step)
	}
	if _, ok := Verify(rfcSecret, prev, now, step); ok {
		t.Fatal("a used code must not pass again")
	}
	old, _ := Code(rfcSecret, Step(now)-3)
	if _, ok := Verify(rfcSecret, old, now, 0); ok {
		t.Fatal("a code 90 seconds old must not pass")
	}
	if _, ok := Verify(rfcSecret, "12345", now, 0); ok {
		t.Fatal("a short code must not pass")
	}
}

func TestURI(t *testing.T) {
	uri := URI("Panel (web-1)", "alice", rfcSecret)
	if !strings.HasPrefix(uri, "otpauth://totp/Panel%20%28web-1%29:alice?") || !strings.Contains(uri, "secret="+rfcSecret) {
		t.Fatalf("uri = %s", uri)
	}
}

func TestStoreCheckUsesRecoveryCodesOnce(t *testing.T) {
	s := &Store{Dir: t.TempDir()}
	codes, hashes, err := NewRecoveryCodes()
	if err != nil || len(codes) != RecoveryCodes || len(hashes) != RecoveryCodes {
		t.Fatalf("codes %v hashes %v err %v", codes, hashes, err)
	}
	if err := s.Put("alice", Record{Secret: rfcSecret, Recovery: hashes}); err != nil {
		t.Fatal(err)
	}
	now := time.Unix(1111111109, 0)
	// Typed in capitals with spaces: still the same code.
	typed := strings.ToUpper(strings.ReplaceAll(codes[3], "-", " "))
	if ok, rec, err := s.Check("alice", typed, now); !ok || !rec || err != nil {
		t.Fatalf("recovery code: %v %v %v", ok, rec, err)
	}
	if ok, _, _ := s.Check("alice", codes[3], now); ok {
		t.Fatal("a recovery code works only once")
	}
	r, _ := s.Get("alice")
	if len(r.Recovery) != RecoveryCodes-1 {
		t.Fatalf("left %d", len(r.Recovery))
	}
	code, _ := Code(rfcSecret, Step(now))
	if ok, rec, _ := s.Check("alice", code, now); !ok || rec {
		t.Fatal("app code should pass")
	}
	if ok, _, _ := s.Check("alice", code, now); ok {
		t.Fatal("app code is single use")
	}
	if _, _, err := s.Check("bob", code, now); err != ErrNotEnabled {
		t.Fatalf("bob: %v", err)
	}
	if _, err := s.Get("../etc/passwd"); err == nil {
		t.Fatal("bad names are refused")
	}
	if on, _ := s.Delete("alice"); !on {
		t.Fatal("delete should report it was on")
	}
	if r, _ := s.Get("alice"); r != nil {
		t.Fatal("record should be gone")
	}
}
