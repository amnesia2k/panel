package recipe

import (
	"context"
	"errors"
	"io/fs"
	"path/filepath"
	"testing"
	"time"

	"panel/helper/internal/jobs"
	"panel/helper/internal/protocol"
	"panel/helper/internal/recipes"
	"panel/helper/internal/rpc"
)

type countingProber struct {
	recipes.BaseProber
	packageReads int
}

func (p *countingProber) InstalledPackages(context.Context) (map[string]bool, error) {
	p.packageReads++
	return map[string]bool{"git": true, "curl": true, "ca-certificates": true, "unzip": true, "htop": true, "jq": true, "tzdata": true}, nil
}
func (p *countingProber) Timezone(context.Context) (string, error) { return "Etc/UTC", nil }
func (p *countingProber) ReadFile(context.Context, string) ([]byte, fs.FileMode, bool, error) {
	return nil, 0, false, nil
}
func (p *countingProber) UnitEnabled(context.Context, string) (bool, error) { return false, nil }

func newService(t *testing.T, p recipes.Prober) *Service {
	t.Helper()
	s, err := New(p)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestListDerivesStatesReadingPackagesOnce(t *testing.T) {
	p := &countingProber{}
	res, err := newService(t, p).List(context.Background(), rpc.Caller{}, rpc.NoParams{})
	if err != nil {
		t.Fatal(err)
	}
	states := map[string]protocol.RecipeState{}
	for _, r := range res.Recipes {
		states[r.ID] = r.State
	}
	if states["essentials"] != protocol.RecipeStateDone || states["timezone"] != protocol.RecipeStateDone ||
		states["unattended-upgrades"] != protocol.RecipeStateTodo {
		t.Fatalf("states %v", states)
	}
	// The vendor engines need their admin password before they can be judged.
	if states["couchdb"] != protocol.RecipeStateNeedsInput {
		t.Fatalf("couchdb is %q, want needs-input", states["couchdb"])
	}
	if p.packageReads != 1 {
		t.Fatalf("dpkg read %d times", p.packageReads)
	}
}

func TestPlanReturnsFieldErrors(t *testing.T) {
	s := newService(t, &countingProber{})
	res, err := s.Plan(context.Background(), rpc.Caller{}, protocol.RecipePlanParams{
		ID: "timezone", Inputs: map[string]interface{}{"timezone": "../etc"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(res.InputErrors) != 1 || res.InputErrors[0].Field != "timezone" || len(res.Changes) != 0 {
		t.Fatalf("%+v", res)
	}
}

func TestPlanAndGet(t *testing.T) {
	s := newService(t, &countingProber{})
	res, err := s.Plan(context.Background(), rpc.Caller{}, protocol.RecipePlanParams{
		ID: "timezone", Inputs: map[string]interface{}{"timezone": "Africa/Lagos"},
	})
	if err != nil || res.State != protocol.RecipeStateTodo || len(res.Changes) != 1 || *res.Changes[0].Timezone != "Africa/Lagos" {
		t.Fatalf("%+v %v", res, err)
	}
	if _, err := s.Get(context.Background(), rpc.Caller{}, protocol.RecipeGetParams{ID: "nope"}); err == nil {
		t.Fatal("unknown id found")
	}
	got, err := s.Get(context.Background(), rpc.Caller{}, protocol.RecipeGetParams{ID: "essentials"})
	if err != nil || len(got.Recipe.Inputs) != 1 || got.Recipe.Inputs[0].Type != protocol.RecipeInputTypeChoices {
		t.Fatalf("%+v %v", got, err)
	}
}

// A recipe applied with non-default inputs is judged against those inputs:
// the zone is Lagos because someone chose Lagos, not "partly done" against
// the UTC default.
func TestListAndGetUseTheLastAppliedInputs(t *testing.T) {
	journal, err := jobs.OpenJournal(filepath.Join(t.TempDir(), "journal.jsonl"), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	at := time.Date(2026, 12, 22, 12, 0, 0, 0, time.UTC)
	for _, j := range []*jobs.Job{
		{ID: "a", RecipeID: "timezone", State: jobs.StateSucceeded, StartedAt: at, Inputs: map[string]any{"timezone": "Africa/Lagos"}},
		// Newer, but it failed: it says nothing about what is on the server.
		{ID: "b", RecipeID: "timezone", State: jobs.StateRolledBack, StartedAt: at.Add(time.Hour), Inputs: map[string]any{"timezone": "Asia/Tokyo"}},
	} {
		if err := journal.Write(j); err != nil {
			t.Fatal(err)
		}
	}
	s := newService(t, &countingProber{}) // zone Etc/UTC
	s.Jobs = &jobs.Runner{Journal: journal}

	res, err := s.List(context.Background(), rpc.Caller{}, rpc.NoParams{})
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range res.Recipes {
		if r.ID == "timezone" && r.State != protocol.RecipeStateTodo {
			t.Fatalf("timezone state %s, want todo against Africa/Lagos", r.State)
		}
	}
	got, err := s.Get(context.Background(), rpc.Caller{}, protocol.RecipeGetParams{ID: "timezone"})
	if err != nil || got.LastInputs["timezone"] != "Africa/Lagos" {
		t.Fatalf("lastInputs %v %v", got.LastInputs, err)
	}
}

func TestListAndPlanReportBlockedRecipes(t *testing.T) {
	s := newService(t, &countingProber{})
	res, err := s.List(context.Background(), rpc.Caller{}, rpc.NoParams{})
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range res.Recipes {
		if r.ID == "ssh-hardening" && (r.State != protocol.RecipeStateBlocked || r.Blocked == nil) {
			t.Fatalf("ssh-hardening with no admin user: %+v", r)
		}
	}
	plan, err := s.Plan(context.Background(), rpc.Caller{}, protocol.RecipePlanParams{ID: "ssh-hardening", Inputs: map[string]any{}})
	if err != nil || plan.State != protocol.RecipeStateBlocked || plan.Blocked == nil || plan.PlanHash != "" {
		t.Fatalf("plan: %+v %v", plan, err)
	}
}

func TestSetupOnlySessionCanOnlyApplySetupRecipes(t *testing.T) {
	s := newService(t, &countingProber{})
	root := rpc.Caller{User: "root", Role: protocol.RoleAdmin, SetupOnly: true}
	_, err := s.Apply(context.Background(), root, protocol.RecipeApplyParams{ID: "essentials", Inputs: map[string]any{}, PlanHash: "x"})
	var rpcErr *rpc.Error
	if !errors.As(err, &rpcErr) || rpcErr.Code != protocol.RpcErrorCodeForbidden {
		t.Fatalf("essentials as setup root: %v", err)
	}
	if r, _ := s.Catalog.Get(AdminUserRecipe); r == nil || !r.Setup {
		t.Fatal("admin-user must be the setup recipe")
	}
	for _, r := range s.Catalog.All() {
		if r.Setup && r.ID != AdminUserRecipe {
			t.Errorf("%s is marked setup; only admin-user may be", r.ID)
		}
	}
}

// adminProber is a server whose admin account was made in the terminal.
type adminProber struct {
	countingProber
	admins []string
}

func (p *adminProber) AdminUsers(context.Context) ([]string, error) { return p.admins, nil }

func TestAdminUserIsDoneWhenAnAdminExists(t *testing.T) {
	state := func(admins []string) protocol.RecipeState {
		res, err := newService(t, &adminProber{admins: admins}).List(context.Background(), rpc.Caller{}, rpc.NoParams{})
		if err != nil {
			t.Fatal(err)
		}
		for _, r := range res.Recipes {
			if r.ID == "admin-user" {
				return r.State
			}
		}
		t.Fatal("no admin-user recipe")
		return ""
	}
	if got := state([]string{"olatilewa"}); got != protocol.RecipeStateDone {
		t.Fatalf("with an admin made by hand: %s", got)
	}
	if got := state(nil); got != protocol.RecipeStateNeedsInput {
		t.Fatalf("with no admin: %s", got)
	}
}

// dockerProber is a server where Docker may already be installed some other
// way than the panel's recipe.
type dockerProber struct {
	countingProber
	packages map[string]bool
	units    map[string]bool
}

func (p *dockerProber) InstalledPackages(context.Context) (map[string]bool, error) {
	return p.packages, nil
}
func (p *dockerProber) UnitExists(_ context.Context, unit string) (bool, error) {
	return p.units[unit], nil
}

func TestDockerSetUpOutsideThePanelIsDone(t *testing.T) {
	summary := func(p *dockerProber) protocol.RecipeSummary {
		res, err := newService(t, p).List(context.Background(), rpc.Caller{}, rpc.NoParams{})
		if err != nil {
			t.Fatal(err)
		}
		for _, r := range res.Recipes {
			if r.ID == "docker" {
				return r
			}
		}
		t.Fatal("no docker recipe")
		return protocol.RecipeSummary{}
	}
	cases := map[string]*dockerProber{
		"docker.io": {packages: map[string]bool{"docker.io": true}},
		"by hand":   {packages: map[string]bool{"docker-ce": true}},
		"snap":      {units: map[string]bool{"snap.docker.dockerd.service": true}},
	}
	for name, p := range cases {
		got := summary(p)
		if got.State != protocol.RecipeStateDone || got.SetUp == nil || got.Blocked != nil {
			t.Fatalf("%s: %+v", name, got)
		}
	}
	if got := summary(&dockerProber{}); got.State == protocol.RecipeStateDone || got.SetUp != nil {
		t.Fatalf("no docker: %+v", got)
	}
}
