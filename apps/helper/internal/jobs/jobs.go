// Package jobs runs recipe plans in the background: one job at a time, each
// step journaled before it runs, live output kept for the panel to show, and
// on any failure the completed steps undone in reverse order.
//
// Jobs live in the helper, not the API, so restarting or upgrading the API
// never interrupts an install. The journal on disk is the record that
// survives the helper itself restarting.
package jobs

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"math"
	"sync"
	"time"

	"panel/helper/internal/recipes"
)

// State is where a job is.
type State string

// Job states.
const (
	StateRunning    State = "running"
	StateSucceeded  State = "succeeded"
	StateFailed     State = "failed"      // failed, and the rollback also failed or wasn't possible
	StateRolledBack State = "rolled-back" // failed, and every completed step was undone
	// StateInterrupted: the helper stopped mid-job (crash, reboot, upgrade).
	// Found on the next start from a journal entry that never finished.
	StateInterrupted State = "interrupted"
)

// StepState is where one step is.
type StepState string

// Step states.
const (
	StepPending StepState = "pending"
	StepRunning StepState = "running"
	StepDone    StepState = "done"
	StepFailed  StepState = "failed"
	StepUndone  StepState = "undone"
	// StepUndoFailed: the step was done, and undoing it failed too.
	StepUndoFailed StepState = "undo-failed"
)

// Step is one change of the job and what became of it.
type Step struct {
	Summary string         `json:"summary"`
	Kind    string         `json:"kind"`
	State   StepState      `json:"state"`
	Error   string         `json:"error,omitempty"`
	Undo    *recipes.Undo  `json:"undo,omitempty"`
	Change  recipes.Change `json:"-"`
	// revert is what an undo job's step runs.
	revert *recipes.Undo
}

// Job is one applied plan.
type Job struct {
	ID       string `json:"id"`
	RecipeID string `json:"recipeId"`
	Title    string `json:"title"`
	User     string `json:"user"`
	// Inputs as given, with passwords blanked: the journal never holds one.
	Inputs map[string]any `json:"inputs"`
	// UndoOf is the job this one undid, for undo jobs.
	UndoOf     string          `json:"undoOf,omitempty"`
	State      State           `json:"state"`
	Steps      []Step          `json:"steps"`
	Error      string          `json:"error,omitempty"`
	StartedAt  time.Time       `json:"startedAt"`
	FinishedAt *time.Time      `json:"finishedAt,omitempty"`
	output     *Output         // nil for jobs read back from the journal
	recipe     *recipes.Recipe // for the final check; nil from the journal
	// raw are the inputs with passwords, for the final check. Memory only.
	raw map[string]any
}

// ErrBusy means a job is already running. One at a time keeps two apt runs
// from fighting over the dpkg lock and keeps rollback simple.
var ErrBusy = errors.New("another job is running")

// ErrPlanChanged means the server no longer matches the previewed plan.
var ErrPlanChanged = errors.New("the server changed since this plan was made")

// ErrNotFound means there is no job with that id.
var ErrNotFound = errors.New("there is no job with that id")

// ErrNothingToDo means the plan is empty: the recipe is already done.
var ErrNothingToDo = errors.New("nothing to change: the recipe is already done")

// Errors for undoing a finished job. Each says why in words a person can
// act on; the RPC layer passes them through.
var (
	ErrNotUndoable   = errors.New("only a job that succeeded can be undone")
	ErrNotLatest     = errors.New("a later job changed this recipe again; undo that one first")
	ErrAlreadyUndone = errors.New("this job has already been undone")
	ErrNothingToUndo = errors.New("this job has nothing that can be undone")
)

// DriftError means the server changed after the job ran, so undoing it
// would overwrite someone's later change.
type DriftError struct{ Change string }

func (e *DriftError) Error() string {
	return "the server changed since this job ran (" + e.Change + "), so undoing it could overwrite that change"
}

// Auditor records one finished job in the audit log.
type Auditor func(j *Job)

// Runner owns the running job and the journal.
type Runner struct {
	Journal *Journal
	Probe   recipes.Prober
	// NewExecutor makes the executor for one job (its id names the backup
	// folder and the transient units).
	NewExecutor func(jobID string) recipes.Executor
	Audit       Auditor
	// OnFinish, if set, is told about every finished job (setup mode ends
	// when the admin-user recipe succeeds).
	OnFinish func(j *Job)
	Now      func() time.Time
	// LogDir keeps finished jobs' output (root-only); "" keeps it in
	// memory only.
	LogDir string

	mu      sync.Mutex
	current *Job
	recent  map[string]*Job // jobs started by this process, for their output
	done    chan struct{}   // closed when the current job ends; for tests
}

// Start re-plans the recipe, checks the plan is the one the person saw, and
// runs it in the background. It returns once the job is journaled.
func (r *Runner) Start(ctx context.Context, recipe *recipes.Recipe, inputs map[string]any, planHash, user string) (*Job, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.current != nil && r.current.State == StateRunning {
		return nil, ErrBusy
	}
	plan, err := recipes.MakePlan(ctx, recipe, inputs, r.Probe)
	if err != nil {
		return nil, err
	}
	if plan.Hash() != planHash {
		return nil, ErrPlanChanged
	}
	if len(plan.Changes) == 0 {
		return nil, ErrNothingToDo
	}
	job := &Job{
		ID: newID(r.now()), RecipeID: recipe.ID, Title: recipe.Title, User: user, Inputs: recipe.Redact(inputs),
		State: StateRunning, StartedAt: r.now().UTC(), output: NewOutput(), recipe: recipe, raw: inputs,
	}
	for _, c := range plan.Changes {
		job.Steps = append(job.Steps, Step{Summary: c.Summary, Kind: string(c.Kind), State: StepPending, Change: c})
	}
	return r.launch(ctx, job, r.run)
}

// launch journals a new job and runs it in the background. r.mu is held.
func (r *Runner) launch(ctx context.Context, job *Job, run func(context.Context, *Job, chan struct{})) (*Job, error) {
	if err := r.Journal.Write(job); err != nil {
		return nil, fmt.Errorf("journal: %w", err)
	}
	r.current = job
	if r.recent == nil {
		r.recent = map[string]*Job{}
	}
	r.recent[job.ID] = job
	r.done = make(chan struct{})
	// The job outlives the RPC call that started it.
	go run(context.WithoutCancel(ctx), job, r.done)
	return job.snapshot(), nil
}

// StartUndo undoes a finished job: its completed steps' undo actions, in
// reverse. Only the newest successful run of a recipe can be undone, and
// only while the server still matches what it left, so an undo never
// overwrites a change made afterwards.
func (r *Runner) StartUndo(ctx context.Context, recipe *recipes.Recipe, id, user string) (*Job, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.current != nil && r.current.State == StateRunning {
		return nil, ErrBusy
	}
	target, ok := r.Journal.Find(id)
	if !ok {
		return nil, ErrNotFound
	}
	if target.State != StateSucceeded || target.UndoOf != "" {
		return nil, ErrNotUndoable
	}
	all, err := r.Journal.List(math.MaxInt)
	if err != nil {
		return nil, err
	}
	for _, j := range all {
		if j.UndoOf == id && j.State == StateSucceeded {
			return nil, ErrAlreadyUndone
		}
		if j.RecipeID == target.RecipeID && j.ID != id && j.State == StateSucceeded && j.StartedAt.After(target.StartedAt) {
			return nil, ErrNotLatest
		}
	}
	plan, err := recipes.MakePlan(ctx, recipe, target.Inputs, r.Probe)
	if err != nil {
		return nil, err
	}
	if len(plan.Changes) > 0 {
		return nil, &DriftError{Change: plan.Changes[0].Summary}
	}
	job := &Job{
		ID: newID(r.now()), RecipeID: target.RecipeID, Title: "Undo: " + target.Title, User: user,
		Inputs: map[string]any{}, UndoOf: id, State: StateRunning, StartedAt: r.now().UTC(), output: NewOutput(),
	}
	job.Steps = undoSteps(target.Steps)
	if len(job.Steps) == 0 {
		return nil, ErrNothingToUndo
	}
	return r.launch(ctx, job, r.runUndo)
}

// undoSteps lists the reverts of a job's done steps, newest first, with
// service reloads last so they load the restored settings.
func undoSteps(steps []Step) []Step {
	var now, later []Step
	for i := len(steps) - 1; i >= 0; i-- {
		u := steps[i].Undo
		if steps[i].State != StepDone || u == nil || u.Kind == "none" {
			continue
		}
		st := Step{Summary: u.Summary, Kind: "undo", State: StepPending, revert: u}
		if u.IsDeferred() {
			later = append(later, st)
		} else {
			now = append(now, st)
		}
	}
	return append(now, later...)
}

func (r *Runner) runUndo(ctx context.Context, job *Job, done chan struct{}) {
	defer close(done)
	out := job.output
	applier := &recipes.Applier{Exec: r.NewExecutor(job.ID), Probe: r.Probe}
	for i := range job.Steps {
		r.setStep(job, i, StepRunning, "", nil)
		out.Printf("↶ %s", job.Steps[i].Summary)
		if err := applier.Revert(ctx, *job.Steps[i].revert, out); err != nil {
			r.setStep(job, i, StepFailed, err.Error(), nil)
			out.Printf("✗ %s", err)
			// Not rolled forward again: the person decides from here.
			r.finish(job, StateFailed, fmt.Sprintf("Undo step %d failed: %s. The steps before it stay undone.", i+1, err))
			return
		}
		r.setStep(job, i, StepDone, "", nil)
		out.Printf("✓ done")
	}
	r.finish(job, StateSucceeded, "")
	out.Printf("Undone.")
}

func (r *Runner) run(ctx context.Context, job *Job, done chan struct{}) {
	defer close(done)
	out := job.output
	applier := &recipes.Applier{Exec: r.NewExecutor(job.ID), Probe: r.Probe}
	failed := -1
	for i := range job.Steps {
		r.setStep(job, i, StepRunning, "", nil)
		out.Printf("▶ %s", job.Steps[i].Summary)
		undo, err := applier.Apply(ctx, job.Steps[i].Change, out)
		// The undo is kept even on failure: a half-done step is undone too.
		var undoPtr *recipes.Undo
		if undo.Kind != "" {
			undoPtr = &undo
		}
		if err != nil {
			r.setStep(job, i, StepFailed, err.Error(), undoPtr)
			out.Printf("✗ %s", err)
			failed = i
			break
		}
		r.setStep(job, i, StepDone, "", undoPtr)
		out.Printf("✓ done")
	}
	var msg string
	if failed >= 0 {
		msg = fmt.Sprintf("Step %d failed: %s", failed+1, job.Steps[failed].Error)
	} else if remaining := r.verify(ctx, job); remaining != "" && !job.recipe.NoVerify {
		// Every step said it worked, but the server doesn't match: undo it
		// all rather than leave a half-configured recipe behind.
		failed = len(job.Steps) - 1
		msg = "The steps ran, but the final check failed: " + remaining
		out.Printf("✗ check failed: %s", remaining)
	} else {
		r.finish(job, StateSucceeded, "")
		out.Printf("All steps done.")
		return
	}
	out.Printf("Undoing the completed steps…")
	state := StateRolledBack
	for _, i := range rollbackOrder(job.Steps[:failed+1]) {
		step := job.Steps[i]
		out.Printf("↶ %s", step.Undo.Summary)
		if err := applier.Revert(ctx, *step.Undo, out); err != nil {
			state = StateFailed
			r.setStep(job, i, StepUndoFailed, joinErr(step.Error, "undo: "+err.Error()), step.Undo)
			out.Printf("✗ undo failed: %s", err)
			continue
		}
		if step.State == StepDone {
			r.setStep(job, i, StepUndone, "", step.Undo)
		}
	}
	r.finish(job, state, msg)
}

// rollbackOrder is the indexes of steps with an undo, newest first, with
// service reloads moved to the end so they see the restored files.
func rollbackOrder(steps []Step) []int {
	var now, later []int
	for i := len(steps) - 1; i >= 0; i-- {
		switch u := steps[i].Undo; {
		case u == nil:
		case u.IsDeferred():
			later = append(later, i)
		default:
			now = append(now, i)
		}
	}
	return append(now, later...)
}

// verify re-plans after applying: a recipe is only done when planning it
// again finds nothing left to change.
func (r *Runner) verify(ctx context.Context, job *Job) string {
	plan, err := recipes.MakePlan(ctx, job.recipe, job.raw, r.Probe)
	if err != nil {
		return err.Error()
	}
	if len(plan.Changes) > 0 {
		return plan.Changes[0].Summary + " is still needed"
	}
	return ""
}

func (r *Runner) setStep(job *Job, i int, s StepState, errMsg string, undo *recipes.Undo) {
	r.mu.Lock()
	job.Steps[i].State = s
	job.Steps[i].Error = errMsg
	job.Steps[i].Undo = undo
	snap := job.snapshot()
	r.mu.Unlock()
	// Journal every step change: after a crash the journal shows exactly
	// which steps ran and how to undo them.
	if err := r.Journal.Write(snap); err != nil {
		job.output.Printf("warning: couldn't write the journal: %s", err)
	}
}

func (r *Runner) finish(job *Job, state State, errMsg string) {
	r.mu.Lock()
	job.Error = errMsg
	job.State = state
	now := r.now().UTC()
	job.FinishedAt = &now
	snap := job.snapshot()
	r.mu.Unlock()
	if err := r.Journal.Write(snap); err != nil {
		job.output.Printf("warning: couldn't write the journal: %s", err)
	}
	if err := r.saveLog(job); err != nil {
		job.output.Printf("warning: couldn't save the job's output: %s", err)
	}
	if r.Audit != nil {
		r.Audit(snap)
	}
	if r.OnFinish != nil {
		r.OnFinish(snap)
	}
}

// Busy reports whether a job is running now, so a panel update can wait
// for it instead of restarting the helper under it.
func (r *Runner) Busy() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.current != nil && r.current.State == StateRunning
}

// Get returns a job and its output lines after seq. Jobs from before the
// helper started come from the journal, without output.
func (r *Runner) Get(id string, after int) (*Job, []Line, int, bool) {
	r.mu.Lock()
	job, ok := r.recent[id]
	var snap *Job
	if ok {
		snap = job.snapshot()
	}
	r.mu.Unlock()
	if ok {
		lines, next := job.output.Since(after)
		return snap, lines, next, true
	}
	j, found := r.Journal.Find(id)
	if !found {
		return nil, nil, 0, false
	}
	lines, next := r.loadLog(id, after)
	return j, lines, next, true
}

// List returns the newest jobs first.
func (r *Runner) List(limit int) ([]*Job, error) {
	return r.Journal.List(limit)
}

// LastInputs returns, per recipe, the inputs of its newest job that
// succeeded: what the person chose last, which the catalog compares the
// machine against instead of the defaults.
func (r *Runner) LastInputs() (map[string]map[string]any, error) {
	list, err := r.Journal.List(math.MaxInt)
	if err != nil {
		return nil, err
	}
	out := map[string]map[string]any{}
	seen := map[string]bool{}
	for _, job := range list { // newest first
		if seen[job.RecipeID] || job.State != StateSucceeded {
			continue
		}
		seen[job.RecipeID] = true
		// An undo means the recipe's last settings are gone again.
		if job.UndoOf == "" {
			out[job.RecipeID] = job.Inputs
		}
	}
	return out, nil
}

// Wait blocks until the current job ends. For tests.
func (r *Runner) Wait() {
	r.mu.Lock()
	done := r.done
	r.mu.Unlock()
	if done != nil {
		<-done
	}
}

func (r *Runner) now() time.Time {
	if r.Now != nil {
		return r.Now()
	}
	return time.Now()
}

// snapshot copies the job so callers never see it change under them.
func (j *Job) snapshot() *Job {
	c := *j
	c.Steps = append([]Step(nil), j.Steps...)
	return &c
}

// newID is sortable by time and unguessable enough to not collide:
// 20261222-153000-a1b2c3.
func newID(t time.Time) string {
	b := make([]byte, 3)
	_, _ = rand.Read(b)
	return t.UTC().Format("20060102-150405") + "-" + hex.EncodeToString(b)
}

func joinErr(a, b string) string {
	if a == "" {
		return b
	}
	return a + "; " + b
}
