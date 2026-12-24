package tools

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"testing"

	"go.yaml.in/yaml/v3"

	"panel/helper/internal/protocol"
	"panel/helper/internal/recipes"
	"panel/helper/internal/rpc"
)

const dpkgOut = "curl\t8.5.0-2ubuntu10\tii \n" +
	"git\t1:2.43.0-1ubuntu7\tii \n" +
	"htop\t3.3.0-4\trc \n" +
	"jq:amd64\t1.7.1-3\tii \n"

const policyOut = `curl:
  Installed: 8.5.0-2ubuntu10
  Candidate: 8.5.0-2ubuntu10.6
  Version table:
     8.5.0-2ubuntu10.6 500
git:
  Installed: 1:2.43.0-1ubuntu7
  Candidate: 1:2.43.0-1ubuntu7
htop:
  Installed: (none)
  Candidate: 3.3.0-4build1
fzf:
  Installed: (none)
  Candidate: (none)
`

func TestParsers(t *testing.T) {
	pkgs := ParseDpkg([]byte(dpkgOut))
	if !pkgs["curl"].Installed || pkgs["curl"].Version != "8.5.0-2ubuntu10" {
		t.Errorf("curl %+v", pkgs["curl"])
	}
	if pkgs["htop"].Installed {
		t.Error("a package with only its config files left counts as installed")
	}
	if !pkgs["jq"].Installed {
		t.Error("the architecture suffix wasn't stripped")
	}
	cand := ParseCandidates([]byte(policyOut))
	if cand["curl"] != "8.5.0-2ubuntu10.6" || cand["htop"] != "3.3.0-4build1" {
		t.Errorf("candidates %v", cand)
	}
	if _, ok := cand["fzf"]; ok {
		t.Error("(none) became a candidate")
	}
}

func TestListTellsAptFromManualAndSnap(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows files have no executable bit")
	}
	root := t.TempDir()
	exe := func(p string) {
		full := filepath.Join(root, p)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte("#!/bin/sh\n"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	exe("/usr/bin/curl")
	exe("/usr/local/bin/nvim") // built by hand
	exe("/snap/bin/rg")
	exe("/usr/local/bin/vim") // vim has no release recipe: stays "by hand"
	s := &Service{Root: root, Run: func(_ context.Context, path string, _ ...string) ([]byte, error) {
		if path == dpkgQueryBin {
			return []byte(dpkgOut), nil
		}
		return []byte(policyOut), nil
	}}
	res, err := s.List(context.Background(), rpc.Caller{}, rpc.NoParams{})
	if err != nil {
		t.Fatal(err)
	}
	by := map[string]protocol.ToolInfo{}
	for _, tool := range res.Tools {
		by[tool.ID] = tool
	}
	if c := by["curl"]; c.Source != protocol.ToolInfoSourceApt || c.Candidate != "8.5.0-2ubuntu10.6" || c.Path != "/usr/bin/curl" {
		t.Errorf("curl %+v", c)
	}
	if n := by["neovim"]; n.Source != protocol.ToolInfoSourceManual || !n.Installed || n.Path != "/usr/local/bin/nvim" {
		t.Errorf("neovim %+v", n)
	}
	if r := by["ripgrep"]; r.Source != protocol.ToolInfoSourceSnap {
		t.Errorf("ripgrep %+v", r)
	}
	if v := by["vim"]; v.Source != protocol.ToolInfoSourceManual {
		t.Errorf("vim %+v", v)
	}
	if h := by["htop"]; h.Installed || h.Source != protocol.ToolInfoSourceNone {
		t.Errorf("htop %+v", h)
	}
	if len(res.Tools) != len(Catalog) || len(by["git"].Examples) == 0 {
		t.Errorf("%d tools", len(res.Tools))
	}
}

// The install and remove recipes offer exactly the catalog's packages, so
// every card can be installed and removed, and nothing else can.
func TestRecipesOfferEveryTool(t *testing.T) {
	var want []string
	for _, tool := range Catalog {
		want = append(want, tool.Package)
	}
	for _, file := range []string{"tool.yaml", "tool-remove.yaml"} {
		data, err := os.ReadFile(filepath.Join("..", "..", "recipes", "catalog", file))
		if err != nil {
			t.Fatal(err)
		}
		var r struct {
			Inputs []struct {
				Options []string `yaml:"options"`
			} `yaml:"inputs"`
		}
		if err := yaml.Unmarshal(data, &r); err != nil {
			t.Fatal(err)
		}
		if len(r.Inputs) != 1 || !slices.Equal(r.Inputs[0].Options, want) {
			t.Errorf("%s offers %v, want %v", file, r.Inputs, want)
		}
	}
}

func TestSettingsNameRealRecipes(t *testing.T) {
	c, err := recipes.LoadCatalog()
	if err != nil {
		t.Fatal(err)
	}
	for _, tool := range Catalog {
		for _, id := range []string{tool.Settings, tool.Release} {
			if _, ok := c.Get(id); id != "" && !ok {
				t.Errorf("%s: no recipe %s", tool.ID, id)
			}
		}
	}
}

func TestPanelsReleaseWinsOverApt(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows files have no executable bit")
	}
	root := t.TempDir()
	for _, p := range []string{"/usr/local/bin/nvim", "/usr/bin/nvim"} {
		if err := os.MkdirAll(filepath.Join(root, filepath.Dir(p)), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, p), nil, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.MkdirAll(filepath.Join(root, "/opt/nvim"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "/opt/nvim/PANEL_VERSION"), []byte("0.13.0\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	s := &Service{Root: root, Run: func(_ context.Context, path string, _ ...string) ([]byte, error) {
		if path == dpkgQueryBin {
			return []byte("neovim\t0.9.5-6ubuntu2\tii \n"), nil
		}
		return nil, nil
	}}
	res, err := s.List(context.Background(), rpc.Caller{}, rpc.NoParams{})
	if err != nil {
		t.Fatal(err)
	}
	for _, tool := range res.Tools {
		if tool.ID == "neovim" && (tool.Source != protocol.ToolInfoSourceRelease || tool.Version != "0.13.0") {
			t.Fatalf("neovim %+v", tool)
		}
	}
}
