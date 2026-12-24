package recipes

import (
	"context"
	"errors"
	"io"
	"slices"
	"strings"
	"testing"
)

func TestToolRemoveIsBlockedWhenOtherSoftwareNeedsIt(t *testing.T) {
	m := newStepMachine()
	m.packages["curl"] = true
	// Ubuntu's ubuntu-server metapackage depends on curl.
	m.removes = []string{"curl", "ubuntu-server"}
	_, err := plan(t, "tool-remove", map[string]any{"tool": "curl"}, m)
	var blocked *BlockedError
	if !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "ubuntu-server") {
		t.Fatalf("err %v, want blocked naming ubuntu-server", err)
	}
}

func TestToolRemovePlansAndUndoesByInstallingAgain(t *testing.T) {
	m := newStepMachine()
	m.packages["htop"] = true
	m.removes = []string{"htop"}
	p, err := plan(t, "tool-remove", map[string]any{"tool": "htop"}, m)
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Changes) != 1 || p.Changes[0].Kind != StepAptRemove || !slices.Equal(p.Changes[0].Packages, []string{"htop"}) {
		t.Fatalf("changes %+v", p.Changes)
	}
	rec := &recorder{}
	a := &Applier{Exec: rec, Probe: m}
	undo, err := a.Apply(context.Background(), p.Changes[0], io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if len(rec.argv) != 1 || !slices.Contains(rec.argv[0], "remove") || rec.argv[0][len(rec.argv[0])-1] != "htop" {
		t.Fatalf("ran %v", rec.argv)
	}
	if undo.Kind != undoAptInstall || !slices.Equal(undo.Packages, []string{"htop"}) {
		t.Fatalf("undo %+v", undo)
	}
	if err := a.Revert(context.Background(), undo, io.Discard); err != nil {
		t.Fatal(err)
	}
	// apt-get update, then the install.
	last := rec.argv[len(rec.argv)-1]
	if !slices.Contains(last, "install") || last[len(last)-1] != "htop" {
		t.Fatalf("undo ran %v", rec.argv)
	}
}

func TestToolRemoveOfAMissingToolDoesNothing(t *testing.T) {
	p, err := plan(t, "tool-remove", map[string]any{"tool": "jq"}, newStepMachine())
	if err != nil || len(p.Changes) != 0 {
		t.Fatalf("changes %+v, err %v", p, err)
	}
}

func TestToolInstallsOnePackage(t *testing.T) {
	p, err := plan(t, "tool", map[string]any{"tool": "neovim"}, newStepMachine())
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Changes) != 1 || !slices.Equal(p.Changes[0].Packages, []string{"neovim"}) {
		t.Fatalf("changes %+v", p.Changes)
	}
}
