//go:build linux

package beneath

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestStaysInsideTheFolder(t *testing.T) {
	outside := t.TempDir()
	secret := filepath.Join(outside, "secret")
	if err := os.WriteFile(secret, []byte("no"), 0o600); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(t.TempDir(), "app")
	must(t, os.MkdirAll(filepath.Join(dir, "src"), 0o755))
	must(t, os.WriteFile(filepath.Join(dir, "src", "main.ts"), []byte("console.log(1)\n"), 0o644))
	must(t, os.Symlink(secret, filepath.Join(dir, "escape")))
	must(t, os.Symlink("../../"+filepath.Base(outside)+"/secret", filepath.Join(dir, "src", "up")))
	must(t, os.Symlink("src/main.ts", filepath.Join(dir, "inside")))

	root, err := Open(dir)
	if errors.Is(err, ErrUnsupported) {
		t.Skip("openat2 unavailable")
	}
	must(t, err)
	defer root.Close()

	entries, truncated, err := root.List("", 100)
	must(t, err)
	if truncated || len(entries) != 3 || entries[0].Name != "src" || entries[0].Kind != KindDir || entries[1].Kind != KindLink {
		t.Fatalf("%+v", entries)
	}
	if data, size, err := root.Read("inside", 1<<20); err != nil || string(data) != "console.log(1)\n" || size != 15 {
		t.Fatalf("inside link: %q %d %v", data, size, err)
	}
	if data, size, err := root.ReadTail("src/main.ts", 5); err != nil || string(data) != "g(1)\n" || size != 15 {
		t.Fatalf("tail: %q %d %v", data, size, err)
	}
	if _, _, err := root.ReadTail("escape", 5); !errors.Is(err, ErrOutside) {
		t.Fatalf("tail through a link out: %v", err)
	}
	if data, _, err := root.Read("src/main.ts", 4); err != nil || string(data) != "cons" {
		t.Fatalf("capped read: %q %v", data, err)
	}
	for _, p := range []string{"escape", "src/up", "../app/src/main.ts"} {
		if _, _, err := root.Read(p, 100); !errors.Is(err, ErrOutside) {
			t.Errorf("%s: %v", p, err)
		}
	}
	if _, _, err := root.Read("src", 100); !errors.Is(err, ErrIsFolder) {
		t.Errorf("folder read: %v", err)
	}
	if _, _, err := root.List("src/main.ts", 100); !errors.Is(err, ErrNotFolder) {
		t.Errorf("file listed: %v", err)
	}
	if _, _, err := root.Read("missing", 100); !errors.Is(err, ErrNotFound) {
		t.Errorf("missing: %v", err)
	}
	if _, err := Open(filepath.Join(dir, "inside")); err == nil {
		t.Error("opened a link as the folder")
	}
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
