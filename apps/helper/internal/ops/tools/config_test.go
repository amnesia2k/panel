package tools

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

func toolByID(t *testing.T, id string) Tool {
	t.Helper()
	tool, err := configTool(id)
	if err != nil {
		t.Fatal(err)
	}
	return tool
}

func TestConfigPathAllowsOnlyTheToolsFiles(t *testing.T) {
	vim, nvim := toolByID(t, "vim"), toolByID(t, "neovim")
	if p, err := configPath(vim, ""); err != nil || p != ".vimrc" {
		t.Errorf("default = %q, %v", p, err)
	}
	for _, ok := range []string{".config/nvim/init.lua", ".config/nvim/lua/config/options.lua", ".config/nvim/lua/plugins/telescope.lua"} {
		if _, err := configPath(nvim, ok); err != nil {
			t.Errorf("%s refused: %v", ok, err)
		}
	}
	for _, bad := range []string{
		".bashrc", ".ssh/authorized_keys", ".config/nvim/../../.ssh/authorized_keys",
		".config/nvim/lua/x.sh", ".config/nvim//init.lua", "/etc/passwd", ".config/nvim/-x.lua", ".config/nvimx/init.lua",
	} {
		if _, err := configPath(nvim, bad); err == nil {
			t.Errorf("%s accepted for neovim", bad)
		}
	}
	if _, err := configPath(vim, ".config/nvim/init.lua"); err == nil {
		t.Error("vim may write Neovim's files")
	}
	if _, err := configTool("fzf"); err == nil {
		t.Error("fzf has no config file to open")
	}
}

func TestCatalogConfigFilesAreSafeNames(t *testing.T) {
	for _, tool := range Catalog {
		for _, f := range tool.ConfigFiles {
			for _, seg := range strings.Split(f, "/") {
				if !segmentPattern.MatchString(seg) || seg == ".." {
					t.Errorf("%s: %s", tool.ID, f)
				}
			}
		}
	}
}

func TestParseConfigReadListsFilesAndContent(t *testing.T) {
	nvim := toolByID(t, "neovim")
	raw := "/home/alice\n1 .config/nvim/init.lua\nF .config/nvim/lua/plugins/b.lua\nF .config/nvim/init.lua\nF .config/nvim/lua/a.lua\nF .config/nvim/evil.sh\n--\nE\nrequire(\"config.lazy\")\n"
	got, err := parseConfigRead(nvim, "alice", ".config/nvim/init.lua", []byte(raw))
	if err != nil {
		t.Fatal(err)
	}
	if got.Home != "/home/alice" || !got.Exists || got.Content != "require(\"config.lazy\")\n" || got.Folder != ".config/nvim" {
		t.Errorf("%+v", got)
	}
	var paths []string
	for _, f := range got.Files {
		paths = append(paths, f.Path)
	}
	if strings.Join(paths, ",") != ".config/nvim/init.lua,.config/nvim/lua/a.lua,.config/nvim/lua/plugins/b.lua" {
		t.Errorf("files %v", paths)
	}
	if got.Sha256 == "" || got.Sha256 == "missing" {
		t.Errorf("sha %q", got.Sha256)
	}
}

func TestParseConfigReadMissingAndRefused(t *testing.T) {
	vim := toolByID(t, "vim")
	got, err := parseConfigRead(vim, "alice", ".vimrc", []byte("/home/alice\n0 .vimrc\n--\nM\n"))
	if err != nil || got.Exists || got.Content != "" || got.Sha256 != "missing" {
		t.Errorf("%+v %v", got, err)
	}
	if _, err := parseConfigRead(vim, "alice", ".vimrc", []byte("/home/alice\n1 .vimrc\n--\nE\nab\x00c")); err == nil {
		t.Error("binary content opened")
	}
	if _, err := parseConfigRead(vim, "alice", ".vimrc", []byte("/home/alice\n1 .vimrc\n--\nE\n"+strings.Repeat("x", MaxConfigBytes+1))); err == nil {
		t.Error("a file over the limit opened")
	}
	if _, err := parseConfigRead(vim, "alice", ".vimrc", []byte("/home/alice\n1 .vimrc\n--\nN\n")); err == nil {
		t.Error("a folder opened as a file")
	}
}

// fakeHome answers configReadScript from a map and records writes.
type fakeHome struct {
	files  map[string]string
	writes map[string]string
	users  []string
}

func (f *fakeHome) run(_ context.Context, user string, argv []string, stdin []byte) ([]byte, error) {
	f.users = append(f.users, user)
	if strings.Contains(argv[2], "mktemp") {
		f.writes[argv[4]] = string(stdin)
		f.files[argv[4]] = string(stdin)
		return nil, nil
	}
	file := argv[4]
	var b strings.Builder
	b.WriteString("/home/" + user + "\n")
	for _, p := range argv[5:] {
		if _, ok := f.files[p]; ok {
			b.WriteString("1 " + p + "\n")
		} else {
			b.WriteString("0 " + p + "\n")
		}
	}
	b.WriteString("--\n")
	if c, ok := f.files[file]; ok {
		b.WriteString("E\n" + c)
	} else {
		b.WriteString("M\n")
	}
	return []byte(b.String()), nil
}

func TestSetSavesBacksUpAndRefusesAStaleEdit(t *testing.T) {
	home := &fakeHome{files: map[string]string{".vimrc": "set number\n"}, writes: map[string]string{}}
	svc := &ConfigService{RunAs: home.run, StateDir: t.TempDir()}
	ctx := context.Background()
	opened, err := svc.Get(ctx, rpc.Caller{}, protocol.ToolsConfigGetParams{Tool: "vim", User: "alice"})
	if err != nil {
		t.Fatal(err)
	}
	res, err := svc.Set(ctx, rpc.Caller{}, protocol.ToolsConfigSetParams{Tool: "vim", User: "alice", Path: ".vimrc", Content: "set number\nset relativenumber", BaseSha256: opened.Sha256})
	if err != nil {
		t.Fatal(err)
	}
	if home.writes[".vimrc"] != "set number\nset relativenumber\n" {
		t.Errorf("wrote %q", home.writes[".vimrc"])
	}
	if res.Backup == nil {
		t.Fatal("no backup")
	}
	if b, err := os.ReadFile(*res.Backup); err != nil || string(b) != "set number\n" {
		t.Errorf("backup %q %v", b, err)
	}
	if info, err := os.Stat(*res.Backup); err == nil && info.Mode().Perm()&0o077 != 0 && filepath.Separator == '/' {
		t.Errorf("backup mode %v", info.Mode())
	}
	// The first sha is stale now: someone else's change must not be lost.
	_, err = svc.Set(ctx, rpc.Caller{}, protocol.ToolsConfigSetParams{Tool: "vim", User: "alice", Path: ".vimrc", Content: "x", BaseSha256: opened.Sha256})
	var rerr *rpc.Error
	if !errors.As(err, &rerr) || rerr.Code != protocol.RpcErrorCodeConflict {
		t.Errorf("stale save: %v", err)
	}
	for _, u := range home.users {
		if u != "alice" {
			t.Errorf("ran as %s", u)
		}
	}
}

func TestSetCreatesANewFileAndRefusesRoot(t *testing.T) {
	home := &fakeHome{files: map[string]string{}, writes: map[string]string{}}
	svc := &ConfigService{RunAs: home.run, StateDir: t.TempDir()}
	ctx := context.Background()
	res, err := svc.Set(ctx, rpc.Caller{}, protocol.ToolsConfigSetParams{Tool: "neovim", User: "alice", Path: ".config/nvim/lua/plugins/x.lua", Content: "return {}\n", BaseSha256: "missing"})
	if err != nil || res.Backup != nil || home.writes[".config/nvim/lua/plugins/x.lua"] != "return {}\n" {
		t.Errorf("%+v %v %v", res, err, home.writes)
	}
	if _, err := svc.Get(ctx, rpc.Caller{}, protocol.ToolsConfigGetParams{Tool: "vim", User: "root"}); err == nil {
		t.Error("root's config opened")
	}
}
