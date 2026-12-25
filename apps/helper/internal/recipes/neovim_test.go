package recipes

import (
	"context"
	"errors"
	"io"
	"slices"
	"strings"
	"testing"
)

// nvimMachine adds links to the step machine: Readlink is what nvim.install
// and nvim.starter use to see what is there.
type nvimMachine struct {
	*stepMachine
	links map[string]string // path → target; "" for something that isn't a link
	dirs  map[string]bool
}

func (m *nvimMachine) DirExists(_ context.Context, p string) (bool, error) { return m.dirs[p], nil }

func (m *nvimMachine) Readlink(_ context.Context, p string) (string, bool, error) {
	t, ok := m.links[p]
	return t, ok, nil
}

func newNvimMachine() *nvimMachine {
	return &nvimMachine{stepMachine: aliceMachine(), links: map[string]string{}}
}

func TestNvimInstallDownloadsLinksAndUndoes(t *testing.T) {
	m := newNvimMachine()
	p, err := plan(t, "neovim-release", map[string]any{}, m)
	if err != nil {
		t.Fatal(err)
	}
	c := p.Changes[0]
	if c.Kind != StepNvimInstall || c.Target != nvimLink || c.FromVersion != "" {
		t.Fatalf("change %+v", c)
	}
	rec := &asRecorder{}
	a := &Applier{Exec: rec, Probe: m}
	undo, err := a.Apply(context.Background(), c, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if rec.files[nvimMarker] != "0.13.0\n" {
		t.Errorf("marker %q", rec.files[nvimMarker])
	}
	if !slices.ContainsFunc(rec.argv, func(a []string) bool { return slices.Contains(a, "--strip-components=1") }) {
		t.Errorf("ran %v", rec.argv)
	}
	if undo.Kind != undoNvimRemove || undo.Target != nvimLink || undo.Path != nvimRoot {
		t.Fatalf("undo %+v", undo)
	}
	// /usr is read-only inside the helper's sandbox: the link is made by ln
	// in its own unit, never by the helper itself.
	ln := []string{lnBin, "-s", "--no-target-directory", "--", nvimRoot + "/bin/nvim", nvimLink}
	if !slices.ContainsFunc(rec.argv, func(a []string) bool { return slices.Equal(a, ln) }) {
		t.Errorf("no ln command in %v", rec.argv)
	}
	rec.argv = nil
	if err := a.Revert(context.Background(), undo, io.Discard); err != nil {
		t.Fatal(err)
	}
	if !slices.ContainsFunc(rec.argv, func(a []string) bool { return slices.Equal(a, []string{rmBin, "-f", "--", nvimLink}) }) {
		t.Errorf("undo didn't remove the link with rm: %v", rec.argv)
	}
}

func TestNvimInstallLeavesAnotherNvimAlone(t *testing.T) {
	m := newNvimMachine()
	m.links[nvimLink] = "/home/alice/bin/nvim"
	var blocked *BlockedError
	if _, err := plan(t, "neovim-release", map[string]any{}, m); !errors.As(err, &blocked) {
		t.Fatalf("err %v", err)
	}
	m = newNvimMachine()
	m.dirs = map[string]bool{nvimRoot: true}
	if _, err := plan(t, "neovim-release", map[string]any{}, m); !errors.As(err, &blocked) {
		t.Fatalf("unmarked /opt/nvim: %v", err)
	}
}

func TestNvimInstallIsDoneWhenLinkedAndMarked(t *testing.T) {
	m := newNvimMachine()
	m.files[nvimMarker] = "0.13.0\n"
	m.links[nvimLink] = nvimRoot + "/bin/nvim"
	p, err := plan(t, "neovim-release", map[string]any{}, m)
	if err != nil || len(p.Changes) != 0 {
		t.Fatalf("plan %+v, err %v", p, err)
	}
}

func TestNvimStarterBacksUpAsTheAccount(t *testing.T) {
	m := newNvimMachine()
	m.links["/home/alice/.config/nvim"] = "" // an existing folder
	p, err := plan(t, "nvim-config", map[string]any{"user": "alice", "starter": "kickstart"}, m)
	if err != nil {
		t.Fatal(err)
	}
	c := p.Changes[0]
	if c.Backup != "/home/alice/.config/nvim.before-panel" || c.User != "alice" {
		t.Fatalf("change %+v", c)
	}
	if !slices.ContainsFunc(p.Warnings, func(w string) bool { return strings.Contains(w, "official release") }) {
		t.Errorf("no warning about an old Neovim: %v", p.Warnings)
	}
	rec := &asRecorder{}
	a := &Applier{Exec: rec, Probe: m}
	undo, err := a.Apply(context.Background(), c, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if len(rec.argv) != 0 {
		t.Fatalf("ran as root: %v", rec.argv)
	}
	for _, call := range rec.as {
		if call.user != "alice" {
			t.Fatalf("ran as %s", call.user)
		}
	}
	if !slices.Contains(rec.as[1].argv, c.Backup) || !slices.Contains(rec.as[3].argv, nvimStarters["kickstart"].Commit) {
		t.Fatalf("ran %+v", rec.as)
	}
	rec.as = nil
	if err := a.Revert(context.Background(), undo, io.Discard); err != nil {
		t.Fatal(err)
	}
	if len(rec.as) != 2 || !slices.Contains(rec.as[1].argv, c.Backup) {
		t.Fatalf("undo ran %+v", rec.as)
	}
}

func TestNvimStarterRefusesToOverwriteAnEarlierBackup(t *testing.T) {
	m := newNvimMachine()
	m.links["/home/alice/.config/nvim"] = ""
	m.links["/home/alice/.config/nvim.before-panel"] = ""
	var blocked *BlockedError
	if _, err := plan(t, "nvim-config", map[string]any{"user": "alice", "starter": "lazyvim"}, m); !errors.As(err, &blocked) {
		t.Fatalf("err %v", err)
	}
}
