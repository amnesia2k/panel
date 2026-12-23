// Package recipe implements the recipe.* and job.* RPC methods: listing the
// built-in setup recipes, planning one, applying a plan as a background job,
// and reading jobs back from the change journal.
package recipe

import (
	"context"
	"errors"
	"sync"

	"panel/helper/internal/jobs"
	"panel/helper/internal/protocol"
	"panel/helper/internal/recipes"
	"panel/helper/internal/rpc"
)

// Service holds the catalog and how to read the machine.
type Service struct {
	Catalog *recipes.Catalog
	Probe   recipes.Prober
	// Jobs runs applied plans; main sets it.
	Jobs *jobs.Runner
}

// AdminUserRecipe creates the admin account; its success ends setup mode.
const AdminUserRecipe = "admin-user"

// New creates the service over the built-in catalog and the machine.
func New(probe recipes.Prober) (*Service, error) {
	c, err := recipes.LoadCatalog()
	if err != nil {
		return nil, err
	}
	return &Service{Catalog: c, Probe: probe}, nil
}

// Register adds the recipe.* methods to the server.
func (s *Service) Register(srv *rpc.Server) {
	rpc.Register(srv, protocol.MethodRecipeList, s.List)
	rpc.Register(srv, protocol.MethodRecipeGet, s.Get)
	rpc.Register(srv, protocol.MethodRecipePlan, s.Plan)
	rpc.Register(srv, protocol.MethodRecipeApply, s.Apply)
	rpc.Register(srv, protocol.MethodJobGet, s.JobGet)
	rpc.Register(srv, protocol.MethodJobList, s.JobList)
	rpc.Register(srv, protocol.MethodJobUndo, s.Undo)
}

// List returns every recipe with its state on this machine, planned with
// the inputs last applied (or the defaults, for a recipe never applied).
func (s *Service) List(ctx context.Context, _ rpc.Caller, _ rpc.NoParams) (protocol.RecipeListResult, error) {
	// One package and zone read for the whole list, not one per recipe.
	probe := &cachedProber{Prober: s.Probe}
	out := protocol.RecipeListResult{Recipes: []protocol.RecipeSummary{}}
	last := s.lastInputs()
	for _, r := range s.Catalog.All() {
		summary := protocol.RecipeSummary{ID: r.ID, Title: r.Title, Description: r.Description, Group: r.Group}
		if r.Instance {
			// One per site or app: there is no single state to show, and
			// planning would reach out to DNS and Git for nothing.
			summary.State = protocol.RecipeStateNeedsInput
			out.Recipes = append(out.Recipes, summary)
			continue
		}
		state, err := stateOf(ctx, r, last[r.ID], probe)
		var blocked *recipes.BlockedError
		switch {
		case errors.As(err, &blocked):
			summary.State, summary.Blocked = protocol.RecipeStateBlocked, &blocked.Reason
		case err != nil:
			return out, probeError(err)
		default:
			summary.State = state
		}
		out.Recipes = append(out.Recipes, summary)
	}
	return out, nil
}

func stateOf(ctx context.Context, r *recipes.Recipe, applied map[string]any, probe recipes.Prober) (protocol.RecipeState, error) {
	if applied != nil {
		plan, err := recipes.MakePlan(ctx, r, applied, probe)
		var inputErrs recipes.InputErrors
		switch {
		case err == nil:
			return protocol.RecipeState(plan.State()), nil
		case !errors.As(err, &inputErrs):
			return "", err
		}
		// The recipe changed in an update and the old inputs no longer
		// fit: judge it by the defaults instead.
	}
	for _, in := range r.Inputs {
		// A password or key left empty means "not given", which is allowed.
		if in.Default == nil && !in.Type.EmptyMeansNotGiven() {
			return protocol.RecipeStateNeedsInput, nil
		}
	}
	plan, err := recipes.MakePlan(ctx, r, nil, probe)
	if err != nil {
		return "", err
	}
	return protocol.RecipeState(plan.State()), nil
}

// lastInputs reads what each recipe was last applied with. A journal that
// can't be read only costs the comparison, so it falls back to defaults.
func (s *Service) lastInputs() map[string]map[string]any {
	if s.Jobs == nil {
		return nil
	}
	last, err := s.Jobs.LastInputs()
	if err != nil {
		return nil
	}
	return last
}

// Get returns one recipe's form.
func (s *Service) Get(_ context.Context, _ rpc.Caller, p protocol.RecipeGetParams) (protocol.RecipeGetResult, error) {
	r, ok := s.Catalog.Get(p.ID)
	if !ok {
		return protocol.RecipeGetResult{}, notFound()
	}
	detail := protocol.RecipeDetail{
		ID: r.ID, Title: r.Title, Description: r.Description, Group: r.Group,
		Inputs: make([]protocol.RecipeInput, 0, len(r.Inputs)),
	}
	for _, in := range r.Inputs {
		detail.Inputs = append(detail.Inputs, protocol.RecipeInput{
			Name: in.Name, Label: in.Label, Help: in.Help, Type: protocol.RecipeInputType(in.Type),
			Default: in.Default, Options: in.Options, Min: in.Min, Max: in.Max,
		})
	}
	return protocol.RecipeGetResult{Recipe: detail, LastInputs: s.lastInputs()[r.ID]}, nil
}

// Plan works out what applying a recipe with the given inputs would change.
// Rejected inputs come back as field errors in the result, not as an RPC
// error, so the form can show each one under its field.
func (s *Service) Plan(ctx context.Context, _ rpc.Caller, p protocol.RecipePlanParams) (protocol.RecipePlanResult, error) {
	out := protocol.RecipePlanResult{
		ID: p.ID, Changes: []protocol.RecipeChange{}, Unchanged: []string{}, InputErrors: []protocol.RecipeFieldError{},
	}
	r, ok := s.Catalog.Get(p.ID)
	if !ok {
		return out, notFound()
	}
	plan, err := recipes.MakePlan(ctx, r, p.Inputs, s.Probe)
	var inputErrs recipes.InputErrors
	if errors.As(err, &inputErrs) {
		out.State = protocol.RecipeStateNeedsInput
		for _, f := range inputErrs {
			out.InputErrors = append(out.InputErrors, protocol.RecipeFieldError{Field: f.Field, Message: f.Message})
		}
		return out, nil
	}
	var blocked *recipes.BlockedError
	if errors.As(err, &blocked) {
		out.State, out.Blocked = protocol.RecipeStateBlocked, &blocked.Reason
		return out, nil
	}
	if err != nil {
		return out, probeError(err)
	}
	out.State = protocol.RecipeState(plan.State())
	out.PlanHash = plan.Hash()
	out.Unchanged = append(out.Unchanged, plan.Unchanged...)
	out.Warnings = plan.Warnings
	for _, c := range plan.Changes {
		out.Changes = append(out.Changes, toProtocolChange(c))
	}
	return out, nil
}

func toProtocolChange(c recipes.Change) protocol.RecipeChange {
	opt := func(s string) *string {
		if s == "" {
			return nil
		}
		return &s
	}
	return protocol.RecipeChange{
		Kind: protocol.RecipeStepKind(c.Kind), Summary: c.Summary, Packages: c.Packages,
		Path: opt(c.Path), Content: opt(c.Content), Previous: c.Previous, Mode: opt(c.Mode),
		Timezone: opt(c.Timezone), Unit: opt(c.Unit),
	}
}

func notFound() error {
	return rpc.Errorf(protocol.RpcErrorCodeNotFound, "There is no recipe with that id.")
}

// probeError keeps the cause in the message: "dpkg-query exited 2" tells
// the person what is wrong with their server, which is the point.
func probeError(err error) error {
	return rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't read the server's current state: %v", err)
}

// cachedProber remembers the package list and zone for one request.
type cachedProber struct {
	recipes.Prober
	mu       sync.Mutex
	packages map[string]bool
	zone     *string
}

func (c *cachedProber) InstalledPackages(ctx context.Context) (map[string]bool, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.packages == nil {
		p, err := c.Prober.InstalledPackages(ctx)
		if err != nil {
			return nil, err
		}
		c.packages = p
	}
	return c.packages, nil
}

func (c *cachedProber) Timezone(ctx context.Context) (string, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.zone == nil {
		z, err := c.Prober.Timezone(ctx)
		if err != nil {
			return "", err
		}
		c.zone = &z
	}
	return *c.zone, nil
}
