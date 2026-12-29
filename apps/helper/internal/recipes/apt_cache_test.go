package recipes

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestAptStampChangesWithApt(t *testing.T) {
	root := t.TempDir()
	status := filepath.Join(root, "var/lib/dpkg/status")
	if err := os.MkdirAll(filepath.Dir(status), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(status, []byte("a"), 0o644); err != nil {
		t.Fatal(err)
	}
	p := SystemProber{Root: root}
	first := p.aptStamp()
	if first == "" || first != p.aptStamp() {
		t.Fatalf("stamp not stable: %q", first)
	}
	storeUpgradable(first, Upgrades{Packages: []string{"openssl"}, Security: []string{"openssl"}})
	if got, ok := cachedUpgradable(first); !ok || len(got.Packages) != 1 || len(got.Security) != 1 {
		t.Fatalf("cache miss: %v %v", got, ok)
	}

	// Installing a package rewrites dpkg's status file.
	later := time.Now().Add(time.Minute)
	if err := os.Chtimes(status, later, later); err != nil {
		t.Fatal(err)
	}
	if _, ok := cachedUpgradable(p.aptStamp()); ok {
		t.Fatal("a changed dpkg status must not reuse the old answer")
	}
	if _, ok := cachedUpgradable(""); ok {
		t.Fatal("an unreadable state must never hit the cache")
	}
}

func TestParseSecurityUpgrades(t *testing.T) {
	out := []byte("Inst openssl [3.0.13-0ubuntu3.4] (3.0.13-0ubuntu3.5 Ubuntu:24.04/noble-updates, Ubuntu:24.04/noble-security [amd64])\n" +
		"Inst libssl3 [3.0.15-1~deb12u1] (3.0.16-1~deb12u1 Debian-Security:12/stable-security [amd64])\n" +
		"Inst htop [3.3.0-4] (3.3.0-4build1 Ubuntu:24.04/noble-updates [amd64])\n" +
		"Conf openssl (3.0.13-0ubuntu3.5 Ubuntu:24.04/noble-security [amd64])\n")
	got := ParseSecurityUpgrades(out)
	if len(got) != 2 || got[0] != "openssl" || got[1] != "libssl3" {
		t.Fatalf("security: %v", got)
	}
	if all := parseAptSim(out, "Inst"); len(all) != 3 {
		t.Fatalf("all: %v", all)
	}
}
