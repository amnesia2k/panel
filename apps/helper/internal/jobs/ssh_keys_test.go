package jobs

import (
	"slices"
	"testing"
	"time"
)

func TestAddedSSHKeysSkipsFailedAndUndoneJobs(t *testing.T) {
	const keyA = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIA1 alice@laptop"
	const keyB = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIB2 alice@desk"
	const keyC = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIC3 alice@old"
	t0 := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	done := []Step{{Kind: "ssh.key", State: StepDone}}
	list := []*Job{
		{ID: "1", RecipeID: "admin-user", State: StateSucceeded, StartedAt: t0, Steps: done,
			Inputs: map[string]any{"username": "alice", "ssh_key": keyA}},
		{ID: "2", RecipeID: "ssh-key-add", State: StateRolledBack, StartedAt: t0.Add(time.Hour), Steps: done,
			Inputs: map[string]any{"username": "alice", "key": keyB}},
		{ID: "3", RecipeID: "ssh-key-add", State: StateSucceeded, StartedAt: t0.Add(2 * time.Hour), Steps: done,
			Inputs: map[string]any{"username": "alice", "key": keyC}},
		{ID: "4", RecipeID: "ssh-key-add", UndoOf: "3", State: StateSucceeded, StartedAt: t0.Add(3 * time.Hour)},
		{ID: "5", RecipeID: "ssh-key-add", State: StateSucceeded, StartedAt: t0.Add(4 * time.Hour), Steps: done,
			Inputs: map[string]any{"username": "bob", "key": keyB}},
	}
	got := addedSSHKeys(list, "alice")
	if !slices.Equal(got, []string{"ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIA1"}) {
		t.Fatalf("added keys = %v", got)
	}
}
