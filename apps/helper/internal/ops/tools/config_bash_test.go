package tools

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"

	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// TestScriptsInARealHome runs the read and write scripts with bash in a
// temporary home: a dotfile kept as a link to a dotfiles folder stays a
// link, a new file's folders are made, and an existing file keeps its mode.
func TestScriptsInARealHome(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("the scripts run on the server, under Linux")
	}
	home := t.TempDir()
	runAs := func(ctx context.Context, _ string, argv []string, stdin []byte) ([]byte, error) {
		cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
		cmd.Env = []string{"HOME=" + home, "PATH=/usr/bin:/bin"}
		cmd.Stdin = bytes.NewReader(stdin)
		return cmd.Output()
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.MkdirAll(filepath.Join(home, "dotfiles"), 0o755))
	must(os.WriteFile(filepath.Join(home, "dotfiles", "vimrc"), []byte("set number\n"), 0o600))
	must(os.Symlink(filepath.Join(home, "dotfiles", "vimrc"), filepath.Join(home, ".vimrc")))
	svc := &ConfigService{RunAs: runAs, StateDir: t.TempDir()}
	ctx := context.Background()

	got, err := svc.Get(ctx, rpc.Caller{}, protocol.ToolsConfigGetParams{Tool: "vim", User: "alice"})
	must(err)
	if !got.Exists || got.Content != "set number\n" || got.Home != home {
		t.Fatalf("%+v", got)
	}
	_, err = svc.Set(ctx, rpc.Caller{}, protocol.ToolsConfigSetParams{Tool: "vim", User: "alice", Path: ".vimrc", Content: "set nonumber\n", BaseSha256: got.Sha256})
	must(err)
	if info, err := os.Lstat(filepath.Join(home, ".vimrc")); err != nil || info.Mode()&os.ModeSymlink == 0 {
		t.Errorf(".vimrc is no longer a link: %v", err)
	}
	b, _ := os.ReadFile(filepath.Join(home, "dotfiles", "vimrc"))
	if string(b) != "set nonumber\n" {
		t.Errorf("dotfiles/vimrc = %q", b)
	}
	if info, _ := os.Stat(filepath.Join(home, "dotfiles", "vimrc")); info.Mode().Perm() != 0o600 {
		t.Errorf("mode %v", info.Mode().Perm())
	}

	p := ".config/nvim/lua/plugins/telescope.lua"
	_, err = svc.Set(ctx, rpc.Caller{}, protocol.ToolsConfigSetParams{Tool: "neovim", User: "alice", Path: p, Content: "return {}", BaseSha256: "missing"})
	must(err)
	got, err = svc.Get(ctx, rpc.Caller{}, protocol.ToolsConfigGetParams{Tool: "neovim", User: "alice", Path: &p})
	must(err)
	if got.Content != "return {}\n" || len(got.Files) != 2 || got.Files[1].Path != p || got.Files[0].Exists {
		t.Errorf("%+v", got)
	}
	leftovers, _ := filepath.Glob(filepath.Join(home, ".config/nvim/lua/plugins/.panel-edit.*"))
	if len(leftovers) > 0 {
		t.Errorf("temporary files left: %v", leftovers)
	}
}
