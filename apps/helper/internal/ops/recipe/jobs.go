package recipe

import (
	"context"
	"errors"
	"strings"

	"panel/helper/internal/jobs"
	"panel/helper/internal/protocol"
	"panel/helper/internal/recipes"
	"panel/helper/internal/rpc"
)

// jobListLimit is how many past jobs the journal page shows.
const jobListLimit = 100

// Apply starts a job for a plan the person has previewed. It re-plans and
// checks the hash, so what runs is exactly what they saw.
func (s *Service) Apply(ctx context.Context, c rpc.Caller, p protocol.RecipeApplyParams) (protocol.RecipeApplyResult, error) {
	r, ok := s.Catalog.Get(p.ID)
	if !ok {
		return protocol.RecipeApplyResult{}, notFound()
	}
	if c.SetupOnly && !r.Setup {
		return protocol.RecipeApplyResult{}, setupOnlyError()
	}
	job, err := s.Jobs.Start(ctx, r, p.Inputs, p.PlanHash, c.User)
	var inputErrs recipes.InputErrors
	switch {
	case err == nil:
		return protocol.RecipeApplyResult{Job: toProtocolJob(job)}, nil
	case errors.Is(err, jobs.ErrBusy):
		return protocol.RecipeApplyResult{}, rpc.Errorf(protocol.RpcErrorCodeConflict, "Another job is running. Wait for it to finish.")
	case errors.Is(err, jobs.ErrPlanChanged):
		return protocol.RecipeApplyResult{}, rpc.Errorf(protocol.RpcErrorCodeConflict,
			"The server changed since this plan was made. Review the new plan before applying it.")
	case errors.Is(err, jobs.ErrNothingToDo):
		return protocol.RecipeApplyResult{}, rpc.Errorf(protocol.RpcErrorCodeConflict, "Nothing to change: this is already done.")
	case errors.As(err, &inputErrs):
		return protocol.RecipeApplyResult{}, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%s", inputErrs.Error())
	}
	var blocked *recipes.BlockedError
	if errors.As(err, &blocked) {
		return protocol.RecipeApplyResult{}, rpc.Errorf(protocol.RpcErrorCodeConflict, "%s", blocked.Reason)
	}
	return protocol.RecipeApplyResult{}, probeError(err)
}

// Undo starts a job that reverses a finished one, newest change first.
func (s *Service) Undo(ctx context.Context, c rpc.Caller, p protocol.JobUndoParams) (protocol.JobUndoResult, error) {
	target, _, _, ok := s.Jobs.Get(p.ID, 0)
	if !ok {
		return protocol.JobUndoResult{}, jobNotFound()
	}
	r, ok := s.Catalog.Get(target.RecipeID)
	if !ok {
		return protocol.JobUndoResult{}, rpc.Errorf(protocol.RpcErrorCodeConflict,
			"This job's recipe is no longer in the panel, so it can't be undone here.")
	}
	job, err := s.Jobs.StartUndo(ctx, r, p.ID, c.User)
	if err == nil {
		return protocol.JobUndoResult{Job: toProtocolJob(job)}, nil
	}
	var drift *jobs.DriftError
	switch {
	case errors.Is(err, jobs.ErrNotFound):
		return protocol.JobUndoResult{}, jobNotFound()
	case errors.Is(err, jobs.ErrBusy):
		return protocol.JobUndoResult{}, rpc.Errorf(protocol.RpcErrorCodeConflict, "Another job is running. Wait for it to finish.")
	case errors.Is(err, jobs.ErrNotUndoable), errors.Is(err, jobs.ErrNotLatest),
		errors.Is(err, jobs.ErrAlreadyUndone), errors.Is(err, jobs.ErrNothingToUndo),
		errors.As(err, &drift):
		return protocol.JobUndoResult{}, rpc.Errorf(protocol.RpcErrorCodeConflict, "%s", sentence(err.Error()))
	}
	return protocol.JobUndoResult{}, probeError(err)
}

// sentence capitalises an error message for the person reading it.
func sentence(s string) string {
	if s == "" {
		return s
	}
	return strings.ToUpper(s[:1]) + s[1:] + "."
}

func jobNotFound() error {
	return rpc.Errorf(protocol.RpcErrorCodeNotFound, "There is no job with that id.")
}

func setupOnlyError() error {
	return rpc.Errorf(protocol.RpcErrorCodeForbidden,
		"While the server is being set up, root can only create the admin user. Log in as that user for everything else.")
}

// JobGet returns a job with its output after a line number, for live views.
func (s *Service) JobGet(_ context.Context, _ rpc.Caller, p protocol.JobGetParams) (protocol.JobGetResult, error) {
	job, lines, next, ok := s.Jobs.Get(p.ID, p.After)
	if !ok {
		return protocol.JobGetResult{}, jobNotFound()
	}
	out := protocol.JobGetResult{Job: toProtocolJob(job), Lines: []protocol.JobLine{}, Next: next}
	if next < p.After {
		out.Next = p.After
	}
	for _, l := range lines {
		out.Lines = append(out.Lines, protocol.JobLine{Seq: l.Seq, Text: l.Text})
	}
	return out, nil
}

// JobList returns the change journal, newest first.
func (s *Service) JobList(_ context.Context, _ rpc.Caller, _ rpc.NoParams) (protocol.JobListResult, error) {
	list, err := s.Jobs.List(jobListLimit)
	if err != nil {
		return protocol.JobListResult{}, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't read the change journal: %v", err)
	}
	out := protocol.JobListResult{Jobs: make([]protocol.Job, 0, len(list))}
	for _, j := range list {
		out.Jobs = append(out.Jobs, toProtocolJob(j))
	}
	return out, nil
}

func toProtocolJob(j *jobs.Job) protocol.Job {
	opt := func(s string) *string {
		if s == "" {
			return nil
		}
		return &s
	}
	inputs := j.Inputs
	if inputs == nil {
		inputs = map[string]any{}
	}
	out := protocol.Job{
		ID: j.ID, RecipeID: j.RecipeID, Title: j.Title, User: j.User, Inputs: inputs,
		State: protocol.JobState(j.State), Error: opt(j.Error), StartedAt: j.StartedAt, FinishedAt: j.FinishedAt,
		UndoOf: opt(j.UndoOf),
		Steps:  make([]protocol.JobStep, 0, len(j.Steps)),
	}
	for _, st := range j.Steps {
		step := protocol.JobStep{
			Summary: st.Summary, Kind: st.Kind, State: protocol.JobStepState(st.State),
			Error: opt(st.Error), Hint: opt(jobs.Explain(st.Kind, st.Error)),
		}
		if st.Undo != nil {
			step.Undo = opt(st.Undo.Summary)
		}
		out.Steps = append(out.Steps, step)
	}
	return out
}
