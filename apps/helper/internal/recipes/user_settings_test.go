package recipes

import (
	"context"
	"errors"
	"io"
	"slices"
	"strings"
	"testing"
)

func aliceMachine() *stepMachine {
	m := newStepMachine()
	m.users["alice"] = UserInfo{Exists: true, Home: "/home/alice"}
	m.packages["git"] = true
	return m
}

func TestParseGitConfig(t *testing.T) {
	got := ParseGitConfig("[user]\n\tname = \"Ada Lovelace\"\n\temail = ada@example.com\n[remote \"origin\"]\n\turl = x\n[Init]\n defaultBranch=main\n")
	if got["user.name"] != "Ada Lovelace" || got["user.email"] != "ada@example.com" || got["init.defaultbranch"] != "main" {
		t.Fatalf("%v", got)
	}
	if _, ok := got["remote.url"]; ok {
		t.Fatal("a subsection's key leaked into its parent")
	}
}

func TestGitConfigSetsOnlyWhatChangedAndUndoesIt(t *testing.T) {
	m := aliceMachine()
	m.files["/home/alice/.gitconfig"] = "[user]\n\tname = Ada\n[init]\n\tdefaultBranch = main\n"
	p, err := plan(t, "git-config", map[string]any{"user": "alice", "name": "Ada", "email": "ada@example.com", "pull": "rebase"}, m)
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Changes) != 1 {
		t.Fatalf("changes %+v", p.Changes)
	}
	c := p.Changes[0]
	if len(c.Settings) != 2 || c.Settings["user.email"] != "ada@example.com" || c.Settings["pull.rebase"] != "true" {
		t.Fatalf("settings %v", c.Settings)
	}
	rec := &asRecorder{}
	a := &Applier{Exec: rec, Probe: m}
	undo, err := a.Apply(context.Background(), c, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if len(rec.as) != 2 || rec.as[0].user != "alice" || !slices.Equal(rec.as[1].argv, []string{gitBin, "config", "--global", "user.email", "ada@example.com"}) {
		t.Fatalf("ran %+v", rec.as)
	}
	rec.as = nil
	if err := a.Revert(context.Background(), undo, io.Discard); err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(rec.as[0].argv, "--unset-all") || !slices.Contains(rec.as[1].argv, "--unset-all") {
		t.Fatalf("undo ran %+v", rec.as)
	}
}

func TestGitConfigRefusesRootAndNeedsGit(t *testing.T) {
	m := aliceMachine()
	var inErr InputErrors
	if _, err := plan(t, "git-config", map[string]any{"user": "root"}, m); !errors.As(err, &inErr) {
		t.Fatalf("root: %v", err)
	}
	delete(m.packages, "git")
	var blocked *BlockedError
	if _, err := plan(t, "git-config", map[string]any{"user": "alice"}, m); !errors.As(err, &blocked) {
		t.Fatalf("no git: %v", err)
	}
}

func TestUserFileBacksUpAndIsOwnedByThePerson(t *testing.T) {
	m := aliceMachine()
	m.files["/home/alice/.tmux.conf"] = "set -g mouse off\n"
	p, err := plan(t, "tmux-config", map[string]any{"user": "alice"}, m)
	if err != nil {
		t.Fatal(err)
	}
	c := p.Changes[0]
	if c.Path != "/home/alice/.tmux.conf" || c.Owner != "alice" || c.Previous == nil || !strings.Contains(c.Content, "set -g mouse on") {
		t.Fatalf("change %+v", c)
	}
	if !strings.Contains(c.Summary, "backed up") {
		t.Errorf("summary %q", c.Summary)
	}
}

func TestPersonAndEmailInputs(t *testing.T) {
	person := &Input{Name: "n", Label: "n", Type: InputPerson}
	email := &Input{Name: "e", Label: "e", Type: InputEmail}
	for _, ok := range []string{"Ada Lovelace", "Olúwatóbi Adé-Ọlá", "Seán O'Brien", ""} {
		if _, err := person.Coerce(ok); err != nil {
			t.Errorf("%q: %v", ok, err)
		}
	}
	for _, bad := range []string{"Ada\nLovelace", "<b>", "Ada \"x\"", "1Ada"} {
		if _, err := person.Coerce(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
	if _, err := email.Coerce("ada@example.com"); err != nil {
		t.Error(err)
	}
	for _, bad := range []string{"ada", "ada@example", "a da@example.com", "ada@exa mple.com"} {
		if _, err := email.Coerce(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
}

// asRecorder records RunAs calls.
type asRecorder struct {
	recorder
	as []struct {
		user string
		argv []string
	}
}

func (r *asRecorder) RunAs(_ context.Context, user string, argv []string, _ []byte, _ io.Writer) error {
	r.as = append(r.as, struct {
		user string
		argv []string
	}{user, argv})
	return nil
}
