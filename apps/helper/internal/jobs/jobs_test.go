package jobs

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"panel/helper/internal/recipes"
)

// machine is a fake server: a prober and an executor over the same state.
type machine struct {
	recipes.BaseProber
	mu       sync.Mutex
	packages map[string]bool
	zone     string
	files    map[string]string
	modes    map[string]fs.FileMode
	enabled  map[string]bool
	// failOn makes any command whose argv contains it fail.
	failOn string
	// ignore makes commands containing it "succeed" without effect.
	ignore string
	// block makes Run wait until it is closed.
	block chan struct{}
	ran   []string
	stdin []string
}

func newMachine() *machine {
	return &machine{packages: map[string]bool{}, zone: "Europe/London", files: map[string]string{},
		modes: map[string]fs.FileMode{}, enabled: map[string]bool{}}
}

func (m *machine) InstalledPackages(context.Context) (map[string]bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := map[string]bool{}
	for k, v := range m.packages {
		out[k] = v
	}
	return out, nil
}
func (m *machine) Timezone(context.Context) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.zone, nil
}
func (m *machine) ReadFile(_ context.Context, p string) ([]byte, fs.FileMode, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	c, ok := m.files[p]
	return []byte(c), m.modes[p], ok, nil
}
func (m *machine) UnitEnabled(_ context.Context, u string) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.enabled[u], nil
}

func (m *machine) Run(_ context.Context, argv []string, out io.Writer) error {
	if m.block != nil {
		<-m.block
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	line := strings.Join(argv, " ")
	m.ran = append(m.ran, line)
	_, _ = fmt.Fprintf(out, "ran %s\n", filepath.Base(argv[0]))
	if m.failOn != "" && strings.Contains(line, m.failOn) {
		return errors.New("exited with code 100")
	}
	if m.ignore != "" && strings.Contains(line, m.ignore) {
		return nil
	}
	verb := ""
	for _, a := range argv[1:] {
		if slices.Contains([]string{"install", "remove", "update", "set-timezone", "enable", "disable"}, a) {
			verb = a
			break
		}
	}
	last := argv[len(argv)-1]
	switch verb {
	case "install", "remove":
		for _, a := range argv[slices.Index(argv, verb)+1:] {
			m.packages[a] = verb == "install"
		}
	case "set-timezone":
		m.zone = last
	case "enable", "disable":
		m.enabled[last] = verb == "enable"
	}
	return nil
}
func (m *machine) WriteFile(p string, c []byte, mode fs.FileMode) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.files[p], m.modes[p] = string(c), mode
	return nil
}
func (m *machine) RemoveFile(p string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.files, p)
	return nil
}
func (m *machine) Backup(p string, _ []byte, _ fs.FileMode) (string, error) {
	return "/backups/" + p, nil
}
func (m *machine) RunInput(ctx context.Context, argv []string, stdin []byte, out io.Writer) error {
	m.mu.Lock()
	m.stdin = append(m.stdin, string(stdin))
	m.mu.Unlock()
	return m.Run(ctx, argv, out)
}
func (m *machine) MakeDir(string, fs.FileMode, string) error { return nil }
func (m *machine) Chown(string, string) error                { return nil }
func (m *machine) RunAs(ctx context.Context, _ string, argv []string, _ []byte, out io.Writer) error {
	return m.Run(ctx, argv, out)
}
func (m *machine) Download(context.Context, string, string, int64, io.Writer) (string, error) {
	return "/download", nil
}
func (m *machine) JobDir() (string, error)                                       { return "/job", nil }
func (m *machine) Symlink(string, string) error                                  { return nil }
func (m *machine) Chmod(string, fs.FileMode) error                               { return nil }
func (m *machine) HTTPStatus(context.Context, string, string, bool) (int, error) { return 200, nil }

const upgradesFile = "/etc/apt/apt.conf.d/52panel-unattended-upgrades"

func setup(t *testing.T, m *machine) (*Runner, *recipes.Recipe, *[]*Job) {
	t.Helper()
	c, err := recipes.LoadCatalog()
	if err != nil {
		t.Fatal(err)
	}
	r, _ := c.Get("unattended-upgrades")
	j, err := OpenJournal(filepath.Join(t.TempDir(), "journal.jsonl"), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	audited := &[]*Job{}
	runner := &Runner{
		Journal: j, Probe: m,
		NewExecutor: func(string) recipes.Executor { return m },
		Audit:       func(job *Job) { *audited = append(*audited, job) },
	}
	return runner, r, audited
}

func hashOf(t *testing.T, r *recipes.Recipe, m *machine, inputs map[string]any) string {
	t.Helper()
	p, err := recipes.MakePlan(context.Background(), r, inputs, m)
	if err != nil {
		t.Fatal(err)
	}
	return p.Hash()
}

func run(t *testing.T, runner *Runner, r *recipes.Recipe, m *machine) *Job {
	t.Helper()
	job, err := runner.Start(context.Background(), r, nil, hashOf(t, r, m, nil), "deploy")
	if err != nil {
		t.Fatal(err)
	}
	runner.Wait()
	got, _, _, ok := runner.Get(job.ID, 0)
	if !ok {
		t.Fatal("job not found")
	}
	return got
}

func TestJobSucceeds(t *testing.T) {
	m := newMachine()
	runner, r, audited := setup(t, m)
	job := run(t, runner, r, m)
	if job.State != StateSucceeded {
		t.Fatalf("state %s: %s", job.State, job.Error)
	}
	if len(*audited) != 1 || (*audited)[0].ID != job.ID {
		t.Fatalf("audited %v", *audited)
	}
	if !m.packages["unattended-upgrades"] || !m.enabled["unattended-upgrades.service"] || m.files[upgradesFile] == "" {
		t.Fatalf("machine %+v", m)
	}
	if m.modes[upgradesFile] != 0o644 {
		t.Fatalf("mode %o", m.modes[upgradesFile])
	}
	if !strings.Contains(m.ran[0], "update") {
		t.Fatalf("apt lists not refreshed first: %v", m.ran)
	}
	// The journal has the finished job, read back from disk.
	fromDisk, ok := runner.Journal.Find(job.ID)
	if !ok || fromDisk.State != StateSucceeded || fromDisk.Steps[1].Undo == nil {
		t.Fatalf("journal %+v", fromDisk)
	}
	_, lines, next, _ := runner.Get(job.ID, 0)
	if len(lines) == 0 || next != lines[len(lines)-1].Seq {
		t.Fatalf("output %v next %d", lines, next)
	}
	if _, more, _, _ := runner.Get(job.ID, next); len(more) != 0 {
		t.Fatalf("lines after next: %v", more)
	}
}

func TestFailureRollsBackInReverse(t *testing.T) {
	m := newMachine()
	m.files[upgradesFile] = "mine\n"
	m.modes[upgradesFile] = 0o640
	m.failOn = "enable"
	runner, r, _ := setup(t, m)
	job := run(t, runner, r, m)
	if job.State != StateRolledBack {
		t.Fatalf("state %s", job.State)
	}
	states := []StepState{job.Steps[0].State, job.Steps[1].State, job.Steps[2].State}
	if !slices.Equal(states, []StepState{StepUndone, StepUndone, StepFailed}) {
		t.Fatalf("steps %v", states)
	}
	if m.packages["unattended-upgrades"] {
		t.Fatal("package not removed")
	}
	if m.files[upgradesFile] != "mine\n" || m.modes[upgradesFile] != 0o640 {
		t.Fatalf("file not restored: %q %o", m.files[upgradesFile], m.modes[upgradesFile])
	}
	if !strings.Contains(job.Error, "Step 3") {
		t.Fatalf("error %q", job.Error)
	}
	// Undo ran newest first: disable (failed step's own undo), then the
	// file, then the package removal.
	tail := m.ran[len(m.ran)-2:]
	if !strings.Contains(tail[0], "disable") || !strings.Contains(tail[1], "remove") {
		t.Fatalf("undo order %v", m.ran)
	}
}

func TestFailedInstallUndoesCleanly(t *testing.T) {
	m := newMachine()
	m.failOn = "install unattended-upgrades"
	runner, r, _ := setup(t, m)
	job := run(t, runner, r, m)
	// The package never arrived, so its undo has nothing to remove and
	// must not fail (apt refuses to remove unknown packages).
	if job.State != StateRolledBack {
		t.Fatalf("state %s: %s", job.State, job.Error)
	}
	for _, c := range m.ran {
		if strings.Contains(c, " remove ") {
			t.Fatalf("removed a package that wasn't installed: %s", c)
		}
	}
}

func TestFinalCheckFailureRollsBack(t *testing.T) {
	m := newMachine()
	m.ignore = "enable" // systemctl "succeeds" but the unit stays disabled
	runner, r, _ := setup(t, m)
	job := run(t, runner, r, m)
	if job.State != StateRolledBack || !strings.Contains(job.Error, "final check") {
		t.Fatalf("state %s: %s", job.State, job.Error)
	}
	if m.packages["unattended-upgrades"] || m.files[upgradesFile] != "" {
		t.Fatal("not rolled back")
	}
}

func TestUndoFailureIsReported(t *testing.T) {
	m := newMachine()
	m.failOn = "unattended-upgrades.service" // enable fails, and so does disable
	runner, r, _ := setup(t, m)
	job := run(t, runner, r, m)
	if job.State != StateFailed || job.Steps[2].State != StepUndoFailed {
		t.Fatalf("state %s, step %s", job.State, job.Steps[2].State)
	}
}

func TestStartRefusals(t *testing.T) {
	m := newMachine()
	runner, r, _ := setup(t, m)
	if _, err := runner.Start(context.Background(), r, nil, "stale", "deploy"); !errors.Is(err, ErrPlanChanged) {
		t.Fatalf("stale hash: %v", err)
	}
	m.block = make(chan struct{})
	if _, err := runner.Start(context.Background(), r, nil, hashOf(t, r, m, nil), "deploy"); err != nil {
		t.Fatal(err)
	}
	if _, err := runner.Start(context.Background(), r, nil, hashOf(t, r, m, nil), "deploy"); !errors.Is(err, ErrBusy) {
		t.Fatalf("second job: %v", err)
	}
	close(m.block)
	runner.Wait()
	m.block = nil
	if _, err := runner.Start(context.Background(), r, nil, hashOf(t, r, m, nil), "deploy"); !errors.Is(err, ErrNothingToDo) {
		t.Fatalf("done recipe: %v", err)
	}
}

func TestJournalMarksInterruptedJobs(t *testing.T) {
	path := filepath.Join(t.TempDir(), "journal.jsonl")
	j := &Journal{Path: path}
	_ = j.Write(&Job{ID: "a", State: StateRunning, StartedAt: time.Now()})
	_ = j.Write(&Job{ID: "b", State: StateSucceeded, StartedAt: time.Now()})
	j2, err := OpenJournal(path, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	a, _ := j2.Find("a")
	b, _ := j2.Find("b")
	if a.State != StateInterrupted || a.FinishedAt == nil || b.State != StateSucceeded {
		t.Fatalf("a %s b %s", a.State, b.State)
	}
	list, _ := j2.List(1)
	if len(list) != 1 {
		t.Fatalf("limit ignored: %d", len(list))
	}
}

func TestOutputLines(t *testing.T) {
	o := NewOutput()
	_, _ = o.Write([]byte("Reading 10%\rReading 100%\nDone"))
	o.Printf("step")
	lines, next := o.Since(0)
	got := []string{}
	for _, l := range lines {
		got = append(got, l.Text)
	}
	if strings.Join(got, "|") != "Reading 100%|Done|step" || next != 3 {
		t.Fatalf("%v next %d", got, next)
	}
	if more, _ := o.Since(2); len(more) != 1 || more[0].Text != "step" {
		t.Fatalf("since 2: %v", more)
	}
}
