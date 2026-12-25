package files

import (
	"context"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"panel/helper/internal/protocol"
	"panel/helper/internal/recipes"
	"panel/helper/internal/rpc"
)

func TestIsSecret(t *testing.T) {
	for _, p := range []string{".env", "api/.env", ".env.production", ".git/config", "certs/server.pem", "tls.key", "id_ed25519", "auth.json"} {
		if !IsSecret(p) {
			t.Errorf("%s isn't secret", p)
		}
	}
	for _, p := range []string{".env.example", ".env.sample", "src/main.ts", "config/keys.ts", "package.json", "git/config"} {
		if IsSecret(p) {
			t.Errorf("%s is secret", p)
		}
	}
}

// machine has only /var/www/api as a folder.
type machine struct{ recipes.BaseProber }

func (machine) DirExists(_ context.Context, p string) (bool, error)        { return p == "/var/www/api", nil }
func (machine) InstalledPackages(context.Context) (map[string]bool, error) { return nil, nil }
func (machine) Timezone(context.Context) (string, error)                   { return "UTC", nil }
func (machine) UnitEnabled(context.Context, string) (bool, error)          { return false, nil }
func (machine) ReadFile(context.Context, string) ([]byte, fs.FileMode, bool, error) {
	return nil, 0, false, nil
}

func TestRefusesBeforeReading(t *testing.T) {
	now := time.Now()
	s := &Service{Probe: machine{}, Now: func() time.Time { return now }}
	ctx := context.Background()
	for name, p := range map[string]protocol.FilesListParams{
		"outside the app roots": {Dir: "/etc", Path: ""},
		"not clean":             {Dir: "/var/www/api/../../etc", Path: ""},
		"escaping path":         {Dir: "/var/www/api", Path: "../../etc"},
		"absolute path":         {Dir: "/var/www/api", Path: "/etc/shadow"},
	} {
		if _, err := s.List(ctx, rpc.Caller{}, p); err == nil {
			t.Errorf("%s: listed", name)
		}
	}
	_, err := s.Read(ctx, rpc.Caller{LastAuthAt: now.Add(-time.Hour)}, protocol.FilesReadParams{Dir: "/var/www/api", Path: ".env"})
	if rpcErr, ok := err.(*rpc.Error); !ok || rpcErr.Code != protocol.RpcErrorCodeReauthRequired {
		t.Fatalf(".env without a fresh password: %v", err)
	}
}

func TestEditablePath(t *testing.T) {
	for _, p := range []string{"src/main.ts", ".env", "a/.gitignore", ".github/workflows/ci.yml"} {
		if err := editablePath(p); err != nil {
			t.Errorf("%s: %v", p, err)
		}
	}
	for _, p := range []string{"", ".git/config", "a/.git/HEAD", "../x", "/etc/passwd", "a//b", "./a"} {
		if err := editablePath(p); err == nil {
			t.Errorf("%s accepted", p)
		}
	}
}

func TestWriteRefusals(t *testing.T) {
	now := time.Now()
	s := &Service{Probe: machine{}, Now: func() time.Time { return now }}
	ctx := context.Background()
	stale := rpc.Caller{LastAuthAt: now.Add(-time.Hour)}
	_, err := s.Write(ctx, stale, protocol.FilesWriteParams{Dir: "/var/www/api", Path: ".env", Content: "A=1", BaseSha256: missing})
	if rpcErr, ok := err.(*rpc.Error); !ok || rpcErr.Code != protocol.RpcErrorCodeReauthRequired {
		t.Fatalf(".env without a fresh password: %v", err)
	}
	_, err = s.Rename(ctx, stale, protocol.FilesRenameParams{Dir: "/var/www/api", From: ".env", To: "notes.txt"})
	if rpcErr, ok := err.(*rpc.Error); !ok || rpcErr.Code != protocol.RpcErrorCodeReauthRequired {
		t.Fatalf("renaming .env without a fresh password: %v", err)
	}
	for name, p := range map[string]protocol.FilesWriteParams{
		"binary":       {Dir: "/var/www/api", Path: "a.txt", Content: "a\x00b", BaseSha256: missing},
		"inside .git":  {Dir: "/var/www/api", Path: ".git/config2", Content: "", BaseSha256: missing},
		"not a folder": {Dir: "/etc", Path: "passwd", Content: "", BaseSha256: missing},
	} {
		if _, err := s.Write(ctx, rpc.Caller{LastAuthAt: now}, p); err == nil {
			t.Errorf("%s: saved", name)
		}
	}
}

func TestParseStatus(t *testing.T) {
	raw := "## main...origin/main [ahead 1]\x00 M app/src/a.ts\x00?? app/new/\x00R  app/b.ts\x00app/old.ts\x00 M other/x.ts\x00UU app/c.ts\x00D  app/d.ts\x00"
	branch, changes, truncated := ParseStatus([]byte(raw), "app/")
	if branch != "main" || truncated {
		t.Fatalf("branch %q", branch)
	}
	want := []protocol.FileChange{
		{Path: "src/a.ts", Status: protocol.FileChangeStatusModified},
		{Path: "new", Status: protocol.FileChangeStatusUntracked},
		{Path: "b.ts", Status: protocol.FileChangeStatusRenamed},
		{Path: "c.ts", Status: protocol.FileChangeStatusConflicted},
		{Path: "d.ts", Status: protocol.FileChangeStatusDeleted},
	}
	if len(changes) != len(want) {
		t.Fatalf("%+v", changes)
	}
	for i := range want {
		if changes[i] != want[i] {
			t.Errorf("%d: %+v, want %+v", i, changes[i], want[i])
		}
	}
	if b, _, _ := ParseStatus([]byte("## No commits yet on dev\x00"), ""); b != "dev" {
		t.Errorf("no commits: %q", b)
	}
	if b, _, _ := ParseStatus([]byte("## HEAD (no branch)\x00"), ""); b != "" {
		t.Errorf("detached: %q", b)
	}
}

func TestBackupKeepsTen(t *testing.T) {
	dir := t.TempDir()
	tick := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	s := &Service{StateDir: dir, Now: func() time.Time { tick = tick.Add(time.Second); return tick }}
	var last string
	for i := 0; i < 12; i++ {
		var err error
		if last, err = s.backup("/var/www/api", "src/a.ts", []byte{byte(i)}); err != nil {
			t.Fatal(err)
		}
	}
	entries, err := os.ReadDir(filepath.Dir(last))
	if err != nil || len(entries) != maxBackups {
		t.Fatalf("%d backups, %v", len(entries), err)
	}
	if got := backupKey(strings.Repeat("a/", 150)); len(got) > 200 {
		t.Fatalf("long key %d", len(got))
	}
}
