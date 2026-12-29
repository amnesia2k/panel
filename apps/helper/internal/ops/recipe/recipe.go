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
	rpc.Register(srv, protocol.MethodSystemUpdates, s.Updates)
}

// listWorkers is how many recipes List plans at once. Each plan mostly
// waits on small read-only commands (ufw, systemctl, sshd -T...); one after
// another they added up to over a second on every visit to the setup page.
const listWorkers = 8

// List returns every recipe with its state on this machine, planned with
// the inputs last applied (or the defaults, for a recipe never applied).
func (s *Service) List(ctx context.Context, _ rpc.Caller, _ rpc.NoParams) (protocol.RecipeListResult, error) {
	// One package, zone and firewall read for the whole list, not one per recipe.
	probe := &cachedProber{Prober: s.Probe}
	last := s.lastInputs()
	all := s.Catalog.All()
	summaries := make([]protocol.RecipeSummary, len(all))
	errs := make([]error, len(all))
	listed := make([]bool, len(all))
	var wg sync.WaitGroup
	slots := make(chan struct{}, listWorkers)
	for i, r := range all {
		wg.Add(1)
		slots <- struct{}{}
		go func() {
			defer func() { <-slots; wg.Done() }()
			if listed[i], errs[i] = recipes.Listed(ctx, r, probe); !listed[i] || errs[i] != nil {
				return
			}
			summaries[i], errs[i] = summarize(ctx, r, last[r.ID], probe)
		}()
	}
	wg.Wait()
	for _, err := range errs {
		if err != nil {
			return protocol.RecipeListResult{Recipes: []protocol.RecipeSummary{}}, probeError(err)
		}
	}
	shown := make([]protocol.RecipeSummary, 0, len(summaries))
	for i, summary := range summaries {
		if listed[i] {
			shown = append(shown, summary)
		}
	}
	return protocol.RecipeListResult{Recipes: shown}, nil
}

// summarize is one catalog entry with its state.
func summarize(ctx context.Context, r *recipes.Recipe, applied map[string]any, probe recipes.Prober) (protocol.RecipeSummary, error) {
	summary := protocol.RecipeSummary{ID: r.ID, Title: r.Title, Description: r.Description, Group: r.Group}
	if r.Instance {
		// One per site or app: there is no single state to show, and
		// planning would reach out to DNS and Git for nothing.
		summary.State = protocol.RecipeStateNeedsInput
		return summary, nil
	}
	// A per-account recipe is done when a person's account has it, however
	// it got there; the note says who and what was found.
	if r.PerPerson != nil {
		people, note, err := recipes.DoneFor(ctx, r, probe)
		if err != nil {
			return summary, err
		}
		if len(people) > 0 {
			summary.State, summary.SetUp, summary.DoneFor = protocol.RecipeStateDone, &note, people
			return summary, nil
		}
	}
	// Software set up outside the panel is done as it is: planning against
	// it would only explain why the panel's own install can't go on top.
	// Once the panel has applied the recipe, its plan is the better judge.
	if applied == nil {
		setUp, err := recipes.AlreadySetUp(ctx, r, probe)
		if err != nil {
			return summary, err
		}
		if setUp != "" {
			summary.State, summary.SetUp = protocol.RecipeStateDone, &setUp
			return summary, nil
		}
	}
	state, err := stateOf(ctx, r, applied, probe)
	var blocked *recipes.BlockedError
	switch {
	case errors.As(err, &blocked):
		summary.State, summary.Blocked = protocol.RecipeStateBlocked, &blocked.Reason
	case err != nil:
		return summary, err
	case state == protocol.RecipeStateNeedsInput && r.PerPerson != nil:
		// Every account was checked and none has it: that is "not set
		// up", not a question for the person.
		summary.State = protocol.RecipeStateTodo
	default:
		summary.State = state
	}
	return summary, nil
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
	if r.DoneWithAdmin {
		admins, err := probe.AdminUsers(ctx)
		if err != nil {
			return "", err
		}
		if len(admins) > 0 {
			return protocol.RecipeStateDone, nil
		}
	}
	for _, in := range r.Inputs {
		// A password or key left empty means "not given", which is allowed.
		if in.Default == nil && !in.Type.EmptyMeansNotGiven() {
			return protocol.RecipeStateNeedsInput, nil
		}
	}
	plan, err := recipes.MakePlan(ctx, r, nil, probe)
	var missing recipes.InputErrors
	if errors.As(err, &missing) {
		// A password left empty is allowed by its type, but some recipes
		// need one before they can be judged (the vendor engines' admin
		// password, until the panel has installed the engine).
		return protocol.RecipeStateNeedsInput, nil
	}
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
func (s *Service) Get(ctx context.Context, _ rpc.Caller, p protocol.RecipeGetParams) (protocol.RecipeGetResult, error) {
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
	if r.PerPerson != nil {
		input := r.PerPerson.Input
		detail.AccountInput = &input
	}
	out := protocol.RecipeGetResult{Recipe: detail, LastInputs: s.lastInputs()[r.ID]}
	people, note, err := recipes.DoneFor(ctx, r, s.Probe)
	if err != nil {
		return out, err
	}
	if len(people) > 0 {
		// The form starts from one of these accounts, and says the rest.
		out.DoneFor, out.SetUp = people, &note
		return out, nil
	}
	if out.LastInputs == nil {
		setUp, err := recipes.AlreadySetUp(ctx, r, s.Probe)
		if err != nil {
			return out, err
		}
		if setUp != "" {
			out.SetUp = &setUp
		}
	}
	return out, nil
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

// cachedProber remembers the package list, zone and firewall for one
// request. It is shared by List's workers, hence the lock.
type cachedProber struct {
	recipes.Prober
	mu       sync.Mutex
	packages map[string]bool
	zone     *string
	firewall *recipes.FirewallState
}

// Firewall runs ufw twice (~0.2 s each), and several recipes ask.
func (c *cachedProber) Firewall(ctx context.Context) (recipes.FirewallState, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.firewall == nil {
		f, err := c.Prober.Firewall(ctx)
		if err != nil {
			return f, err
		}
		c.firewall = &f
	}
	return *c.firewall, nil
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
