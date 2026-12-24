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
	storeUpgradable(first, []string{"openssl"})
	if got, ok := cachedUpgradable(first); !ok || len(got) != 1 {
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
