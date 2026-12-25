//go:build linux

package beneath

import (
	"errors"
	"os"
	"path/filepath"
	"syscall"
	"testing"
)

// nobody is the account changes are made as in the test: any non-root uid.
const nobody = 65534

// TestWritesAsTheOwner needs root (it acts as another account); CI's
// container tests and a root shell run it, a normal account skips it.
func TestWritesAsTheOwner(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("needs root to act as another account")
	}
	outside := t.TempDir()
	must(t, os.WriteFile(filepath.Join(outside, "target"), []byte("keep"), 0o666))
	base := t.TempDir()
	must(t, os.Chmod(base, 0o755))
	dir := filepath.Join(base, "app")
	must(t, os.MkdirAll(filepath.Join(dir, "src"), 0o755))
	must(t, os.WriteFile(filepath.Join(dir, "src", "main.ts"), []byte("old\n"), 0o640))
	must(t, os.WriteFile(filepath.Join(dir, "root-only"), []byte("root\n"), 0o644))
	must(t, os.Symlink(filepath.Join(outside, "target"), filepath.Join(dir, "escape")))
	for _, p := range []string{dir, filepath.Join(dir, "src"), filepath.Join(dir, "src", "main.ts")} {
		must(t, os.Lchown(p, nobody, nobody))
	}
	root, err := Open(dir)
	if errors.Is(err, ErrUnsupported) {
		t.Skip("openat2 unavailable")
	}
	must(t, err)
	defer root.Close()
	c, err := root.Owner()
	must(t, err)
	if c.UID != nobody {
		t.Fatalf("owner %+v", c)
	}

	must(t, root.WriteFile("src/main.ts", []byte("new\n"), c))
	st := stat(t, filepath.Join(dir, "src", "main.ts"))
	if data, _ := os.ReadFile(filepath.Join(dir, "src", "main.ts")); string(data) != "new\n" || st.Mode&0o777 != 0o640 || st.Uid != nobody {
		t.Fatalf("replace: %q mode %o uid %d", data, st.Mode&0o777, st.Uid)
	}
	must(t, root.WriteFile("src/new.ts", []byte("x"), c))
	if st := stat(t, filepath.Join(dir, "src", "new.ts")); st.Mode&0o777 != 0o644 || st.Uid != nobody {
		t.Fatalf("new file mode %o uid %d", st.Mode&0o777, st.Uid)
	}
	// Root's file is the owner's to read but not to write: the kernel says no.
	if err := root.WriteFile("root-only", []byte("x"), c); !errors.Is(err, ErrDenied) {
		t.Fatalf("root's file: %v", err)
	}
	if err := root.WriteFile("escape", []byte("x"), c); !errors.Is(err, ErrOutside) {
		t.Fatalf("link out: %v", err)
	}
	if data, _ := os.ReadFile(filepath.Join(outside, "target")); string(data) != "keep" {
		t.Fatal("wrote outside the folder")
	}
	if err := root.WriteFile("x", nil, Cred{}); !errors.Is(err, ErrRoot) {
		t.Fatalf("as root: %v", err)
	}
	must(t, root.Mkdir("lib", c))
	if st := stat(t, filepath.Join(dir, "lib")); st.Mode&0o777 != 0o755 || st.Uid != nobody {
		t.Fatalf("mkdir mode %o", st.Mode&0o777)
	}
	must(t, root.CreateFile("lib/a.ts", c))
	if err := root.CreateFile("lib/a.ts", c); !errors.Is(err, ErrExists) {
		t.Fatalf("create twice: %v", err)
	}
	if err := root.Rename("src/new.ts", "lib/a.ts", c); !errors.Is(err, ErrExists) {
		t.Fatalf("rename over: %v", err)
	}
	must(t, root.Rename("src/new.ts", "lib/b.ts", c))
	if err := root.Remove("lib", c); !errors.Is(err, ErrNotEmpty) {
		t.Fatalf("remove full folder: %v", err)
	}
	must(t, root.Remove("lib/a.ts", c))
	must(t, root.Remove("lib/b.ts", c))
	must(t, root.Remove("lib", c))
	if _, err := os.Stat(filepath.Join(dir, "lib")); !os.IsNotExist(err) {
		t.Fatal("lib still there")
	}
	// The thread went back to root afterwards.
	must(t, os.WriteFile(filepath.Join(dir, "root-only"), []byte("still root\n"), 0o644))
}

func stat(t *testing.T, p string) syscall.Stat_t {
	t.Helper()
	var st syscall.Stat_t
	must(t, syscall.Lstat(p, &st))
	return st
}
