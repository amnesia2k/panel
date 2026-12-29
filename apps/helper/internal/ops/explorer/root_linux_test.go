package explorer

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"panel/helper/internal/beneath"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// nobodyUID is the unprivileged account every Debian and Ubuntu has.
const nobodyUID = 65534

// needRoot skips a test unless go test runs as root (CI runs these with
// sudo in a step of their own).
func needRoot(t *testing.T) {
	t.Helper()
	if os.Geteuid() != 0 {
		t.Skip("needs root: sudo go test ./internal/ops/explorer/")
	}
}

func nobody() Account { return Account{Name: "nobody", UID: nobodyUID, GID: nobodyUID} }

func TestAsRestoresRootAfterAPanic(t *testing.T) {
	needRoot(t)
	func() {
		defer func() { _ = recover() }()
		_ = beneath.As(beneath.Cred{UID: nobodyUID, GID: nobodyUID}, func() error { panic("boom") })
	}()
	// A fresh As on whatever thread is next must still start from root.
	if uid, gid := beneath.FSIdentity(); uid != 0 || gid != 0 {
		t.Fatalf("after a panic the thread runs as %d:%d", uid, gid)
	}
	dir := t.TempDir()
	if err := os.WriteFile(dir+"/root-only", []byte("x"), 0o600); err != nil {
		t.Fatalf("root can't write after a panic: %v", err)
	}
}

func TestListingAsAnAccountMatchesItsPermissions(t *testing.T) {
	needRoot(t)
	tree := t.TempDir()
	// t.TempDir's folders are 0700; nobody must get as far as private/.
	for _, dir := range []string{filepath.Dir(tree), tree} {
		if err := os.Chmod(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Mkdir(tree+"/private", 0o700); err != nil {
		t.Fatal(err)
	}
	write(t, tree+"/private/notes", "x")
	write(t, tree+"/open.txt", "hello")
	s := &Service{StateDir: t.TempDir(), Lookup: fakeAccounts(nobody(), Account{Name: "root"})}
	c := rpc.Caller{User: "nobody", Role: protocol.RoleAdmin, Ticket: "t", LastAuthAt: time.Now()}

	out, err := s.Ls(context.Background(), c, protocol.FilesLsParams{Path: tree + "/private", Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if out.Denied == nil || out.Denied.Path != tree+"/private" || out.Denied.Owner != "root" || out.Denied.Perm != 0o700 {
		t.Fatalf("denied = %+v, want who owns the folder and its mode", out.Denied)
	}
	if _, err := s.Cat(context.Background(), c, protocol.FilesPathParams{Path: tree + "/open.txt"}); err != nil {
		t.Fatalf("a world-readable file: %v", err)
	}
	if _, err := s.Save(context.Background(), c, protocol.FilesSaveParams{Path: tree + "/new.txt", Content: "x", BaseSha256: missing}); !isCode(err, protocol.RpcErrorCodeForbidden) {
		t.Fatalf("nobody wrote into a root folder: err = %v", err)
	}

	// View as root opens it.
	if _, err := s.RootOn(context.Background(), c, rpc.NoParams{}); err != nil {
		t.Fatal(err)
	}
	out, err = s.Ls(context.Background(), c, protocol.FilesLsParams{Path: tree + "/private", Mode: protocol.FilesModeRoot, Limit: 10})
	if err != nil || out.Denied != nil || len(out.Entries) != 1 {
		t.Fatalf("as root = %+v, %v", out, err)
	}
	if uid, _ := beneath.FSIdentity(); uid != 0 {
		t.Fatalf("the thread was left as uid %d", uid)
	}
}

func TestLockedPathsStayLockedForRoot(t *testing.T) {
	needRoot(t)
	s := &Service{StateDir: t.TempDir(), Lookup: fakeAccounts(Account{Name: "root"})}
	write(t, s.StateDir+"/totp/root", "SECRET")
	c := rpc.Caller{User: "root", Role: protocol.RoleAdmin, Ticket: "t", LastAuthAt: time.Now()}
	if _, err := s.Cat(context.Background(), c, protocol.FilesPathParams{Path: s.StateDir + "/totp/root", Mode: protocol.FilesModeRoot}); !isCode(err, protocol.RpcErrorCodeForbidden) {
		t.Fatalf("root read the TOTP secrets: err = %v", err)
	}
}
