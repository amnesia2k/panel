package config

import (
	"os"
	"path/filepath"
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
