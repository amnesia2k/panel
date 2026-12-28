package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func load(t *testing.T, text string) Config {
	t.Helper()
	path := filepath.Join(t.TempDir(), "config.toml")
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	return cfg
}

func TestRootMayLogInUnlessTheFileSaysNo(t *testing.T) {
	if cfg := load(t, "[server]\nport = 8443\n"); !cfg.Auth.AllowRoot {
		t.Fatal("a config without allow_root lets root log in (the Phase 8 default)")
	}
	// Installs from before Phase 8 wrote false, and updates never rewrite it.
	if cfg := load(t, "[auth]\nallow_root = false\n"); cfg.Auth.AllowRoot {
		t.Fatal("an explicit allow_root = false is kept")
	}
	if cfg, err := Load(filepath.Join(t.TempDir(), "missing.toml")); err != nil || !cfg.Auth.AllowRoot {
		t.Fatalf("no file: %+v %v", cfg.Auth, err)
	}
}
func loadFiles(t *testing.T, body string) (Config, error) {
	t.Helper()
	p := filepath.Join(t.TempDir(), "config.toml")
	if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	return Load(p)
}

func TestFilesDefaults(t *testing.T) {
	cfg, err := loadFiles(t, "[server]\nport = 8443\n")
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Files.UploadMaxMB != DefaultUploadMaxMB || cfg.Files.UploadKeepFreeMB != DefaultUploadKeepFreeMB {
		t.Fatalf("files = %+v, want the defaults", cfg.Files)
	}
}

func TestFilesLimitsAreRead(t *testing.T) {
	cfg, err := loadFiles(t, "[files]\nupload_max_mb = 50\nupload_keep_free_mb = 0\n")
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Files.UploadMaxMB != 50 || cfg.Files.UploadKeepFreeMB != 0 {
		t.Fatalf("files = %+v", cfg.Files)
	}
}

func TestFilesLimitsOutOfRange(t *testing.T) {
	for _, body := range []string{"[files]\nupload_max_mb = 0\n", "[files]\nupload_keep_free_mb = -1\n", "[files]\nupload_max_mb = 999999999\n"} {
		if _, err := loadFiles(t, body); err == nil || !strings.Contains(err.Error(), "files.") {
			t.Errorf("%q: err = %v, want a files.* error", body, err)
		}
	}
}
