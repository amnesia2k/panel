//go:build systemintegration

// Applies real recipes to the machine it runs on: apt, systemd-run,
// timedatectl and file writes under /etc. Only for a throwaway systemd
// container or VM, as root:
//
//	GOOS=linux go test -c -tags systemintegration -o jobs.test ./internal/jobs
//	(copy into the box) ./jobs.test -test.v
package jobs

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"panel/helper/internal/recipes"
)

func systemRunner(t *testing.T) *Runner {
	t.Helper()
	if os.Geteuid() != 0 {
		t.Skip("needs root on a throwaway machine")
	}
	dir := t.TempDir()
	j, err := OpenJournal(filepath.Join(dir, "journal.jsonl"), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	return &Runner{
		Journal: j, Probe: recipes.SystemProber{},
		NewExecutor: func(id string) recipes.Executor {
			return recipes.SystemExecutor{BackupDir: filepath.Join(dir, "backups"), JobID: id}
		},
	}
}

func applyReal(t *testing.T, runner *Runner, r *recipes.Recipe, inputs map[string]any) *Job {
	t.Helper()
	plan, err := recipes.MakePlan(context.Background(), r, inputs, recipes.SystemProber{})
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range plan.Changes {
		t.Logf("plan: %s", c.Summary)
	}
	job, err := runner.Start(context.Background(), r, inputs, plan.Hash(), "integration")
	if err != nil {
		t.Fatal(err)
	}
	runner.Wait()
	got, lines, _, _ := runner.Get(job.ID, 0)
	for _, l := range lines {
		t.Logf("  | %s", l.Text)
	}
	return got
}

func TestSystemApplyAndVerify(t *testing.T) {
	runner := systemRunner(t)
	c, _ := recipes.LoadCatalog()
	for _, id := range []string{"unattended-upgrades", "timezone"} {
		r, _ := c.Get(id)
		inputs := map[string]any{}
		if id == "timezone" {
			inputs["timezone"] = "Africa/Lagos"
		}
		job := applyReal(t, runner, r, inputs)
		if job.State != StateSucceeded {
			t.Fatalf("%s: %s %s", id, job.State, job.Error)
		}
		again, err := recipes.MakePlan(context.Background(), r, inputs, recipes.SystemProber{})
		if err != nil || again.State() != recipes.StateDone {
			t.Fatalf("%s not done after apply: %+v %v", id, again, err)
		}
	}
	b, err := os.ReadFile("/etc/apt/apt.conf.d/52panel-unattended-upgrades")
	if err != nil || !strings.HasPrefix(string(b), "// Managed by Panel") {
		t.Fatalf("file: %q %v", b, err)
	}
	info, _ := os.Stat("/etc/apt/apt.conf.d/52panel-unattended-upgrades")
	if info.Mode().Perm() != 0o644 {
		t.Fatalf("mode %o (the helper's umask leaked?)", info.Mode().Perm())
	}
}

// A recipe whose last step fails on a real system: the file written before
// it must be restored to what the person had.
func TestSystemRollback(t *testing.T) {
	runner := systemRunner(t)
	const path = "/etc/sysctl.d/90-panel-integration.conf"
	// Chmod after writing: under the helper's UMask=0077 WriteFile alone
	// would give 0600, and the test must start from a known mode.
	if err := os.WriteFile(path, []byte("# mine\n"), 0o640); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0o640); err != nil {
		t.Fatal(err)
	}
	defer os.Remove(path)
	r, err := recipes.Parse([]byte(`
id: integration-rollback
title: Rollback test
group: test
steps:
  - kind: file.write
    path: ` + path + `
    content: "vm.swappiness = 10"
  - kind: apt.install
    packages: [panel-no-such-package]
`))
	if err != nil {
		t.Fatal(err)
	}
	job := applyReal(t, runner, r, nil)
	if job.State != StateRolledBack {
		t.Fatalf("state %s: %s", job.State, job.Error)
	}
	b, _ := os.ReadFile(path)
	info, _ := os.Stat(path)
	if string(b) != "# mine\n" || info.Mode().Perm() != 0o640 {
		t.Fatalf("not restored: %q %o", b, info.Mode().Perm())
	}
	t.Logf("error shown: %s", job.Error)
}
