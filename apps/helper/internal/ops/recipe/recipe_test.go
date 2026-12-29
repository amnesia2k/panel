package recipe

import (
	"context"
	"errors"
	"io/fs"
	"path/filepath"
	"strings"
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

// peopleProber is a server with people's accounts and what is in their
// homes, set up outside the panel.
type peopleProber struct {
	countingProber
	packages map[string]bool
	users    map[string]recipes.UserInfo
	dirs     map[string][]string
	files    map[string]string
	upgrades recipes.Upgrades
}

func (p *peopleProber) InstalledPackages(context.Context) (map[string]bool, error) {
	return p.packages, nil
}
func (p *peopleProber) People(context.Context) ([]recipes.Person, error) {
	var out []recipes.Person
	for name := range p.users {
		out = append(out, recipes.Person{Name: name})
	}
	return out, nil
}
func (p *peopleProber) User(_ context.Context, name string) (recipes.UserInfo, error) {
	return p.users[name], nil
}
func (p *peopleProber) ListDir(_ context.Context, path string) ([]string, error) {
	return p.dirs[path], nil
}
func (p *peopleProber) ReadFile(_ context.Context, path string) ([]byte, fs.FileMode, bool, error) {
	content, ok := p.files[path]
	return []byte(content), 0o644, ok, nil
}
func (p *peopleProber) PendingUpgrades(context.Context) (recipes.Upgrades, error) {
	return p.upgrades, nil
}

func summaries(t *testing.T, p recipes.Prober) map[string]protocol.RecipeSummary {
	t.Helper()
	res, err := newService(t, p).List(context.Background(), rpc.Caller{}, rpc.NoParams{})
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]protocol.RecipeSummary{}
	for _, r := range res.Recipes {
		out[r.ID] = r
	}
	return out
}

// The owner's server: ola is in the docker group and has Node.js and PM2
// through nvm, none of it applied by the panel. Every per-account step
// used to say "Needs your input" without looking.
func TestPerAccountStepsAreDoneForWhoeverHasThem(t *testing.T) {
	p := &peopleProber{
		packages: map[string]bool{},
		users: map[string]recipes.UserInfo{
			"ola": {Exists: true, Home: "/home/ola", Groups: []string{"docker", "ola", "sudo"}},
			"sam": {Exists: true, Home: "/home/sam", Groups: []string{"sam"}},
		},
		dirs: map[string][]string{"/home/ola/.nvm/versions/node": {"v22.4.0", "v24.11.0", "garbage"}},
		files: map[string]string{
			"/home/ola/.nvm/versions/node/v22.4.0/lib/node_modules/pm2/package.json": `{"version":"7.1.4"}`,
		},
	}
	got := summaries(t, p)
	want := map[string]string{
		"node":          "Done for ola (Node.js 24.11.0 through nvm).",
		"pm2":           "Done for ola (PM2 7.1.4).",
		"docker-access": "Done for ola (in the docker group).",
	}
	for id, note := range want {
		s := got[id]
		if s.State != protocol.RecipeStateDone || s.SetUp == nil || *s.SetUp != note || len(s.DoneFor) != 1 || s.DoneFor[0] != "ola" {
			t.Fatalf("%s: %+v", id, s)
		}
	}

	// Nobody has it: not set up, rather than a question for the person.
	empty := summaries(t, &peopleProber{packages: map[string]bool{}, users: map[string]recipes.UserInfo{
		"sam": {Exists: true, Home: "/home/sam", Groups: []string{"sam"}},
	}})
	for id := range want {
		if s := empty[id]; s.State != protocol.RecipeStateTodo || s.DoneFor != nil {
			t.Fatalf("%s with nobody: %+v", id, s)
		}
	}

	// The form starts from the account it is done for.
	detail, err := newService(t, p).Get(context.Background(), rpc.Caller{}, protocol.RecipeGetParams{ID: "node"})
	if err != nil || len(detail.DoneFor) != 1 || detail.DoneFor[0] != "ola" || detail.SetUp == nil ||
		detail.Recipe.AccountInput == nil || *detail.Recipe.AccountInput != "user" {
		t.Fatalf("get: %+v %v", detail, err)
	}
}

// Go and Python already on the server count as done, with a plain note of
// what is there, instead of "Partly done" against the panel's own install.
func TestToolchainsAlreadyThereAreDone(t *testing.T) {
	cases := []struct {
		name string
		p    *peopleProber
		id   string
		note string
	}{
		{"apt's Go", &peopleProber{packages: map[string]bool{"golang-go": true}}, "go", "package golang-go"},
		{"Go by hand", &peopleProber{packages: map[string]bool{}, files: map[string]string{"/usr/local/go/VERSION": "go1.25.3\ntime 2026-01-01"}}, "go", "go1.25.3 in /usr/local/go"},
		{"Python without pip", &peopleProber{packages: map[string]bool{"python3": true, "python3-venv": true}}, "python", "Not installed yet: python3-pip;"},
		{"Node.js for everyone", &peopleProber{packages: map[string]bool{"nodejs": true}}, "node", "package nodejs"},
		{"PM2 for everyone", &peopleProber{packages: map[string]bool{}, files: map[string]string{"/usr/lib/node_modules/pm2/package.json": "{}"}}, "pm2", "/usr/lib/node_modules/pm2)"},
	}
	for _, c := range cases {
		s := summaries(t, c.p)[c.id]
		if s.State != protocol.RecipeStateDone || s.SetUp == nil || !strings.Contains(*s.SetUp, c.note) {
			t.Fatalf("%s: %+v", c.name, s)
		}
	}
	if s := summaries(t, &peopleProber{packages: map[string]bool{}})["go"]; s.State == protocol.RecipeStateDone {
		t.Fatalf("no Go: %+v", s)
	}
}

func TestUpdatesCountsWhatWaits(t *testing.T) {
	p := &peopleProber{upgrades: recipes.Upgrades{Packages: []string{"openssl", "htop"}, Security: []string{"openssl"}, ListsAge: 3 * time.Hour}}
	res, err := newService(t, p).Updates(context.Background(), rpc.Caller{}, rpc.NoParams{})
	if err != nil || len(res.Packages) != 2 || len(res.Security) != 1 || res.ListsAgeSeconds == nil || *res.ListsAgeSeconds != 3*3600 {
		t.Fatalf("%+v %v", res, err)
	}
	none, err := newService(t, &peopleProber{upgrades: recipes.Upgrades{ListsAge: recipes.NoLists}}).Updates(context.Background(), rpc.Caller{}, rpc.NoParams{})
	if err != nil || none.Packages == nil || none.Security == nil || none.ListsAgeSeconds != nil {
		t.Fatalf("no lists: %+v %v", none, err)
	}
}

// staleProber answers Upgradable with lists of a given age.
type staleProber struct {
	countingProber
	age time.Duration
}

func (p *staleProber) Upgradable(context.Context) ([]string, time.Duration, error) {
	return nil, p.age, nil
}

func TestListsAreRefreshedOnlyWhenNothingElseDoes(t *testing.T) {
	now := time.Date(2026, 12, 29, 12, 0, 0, 0, time.UTC)
	fresh := &Service{Probe: &staleProber{age: 13 * time.Hour}}
	if fresh.listsNeedRefresh(context.Background(), time.Time{}, now) {
		t.Fatal("lists apt's timer refreshed this morning were refreshed again")
	}
	stale := &Service{Probe: &staleProber{age: 3 * 24 * time.Hour}}
	if !stale.listsNeedRefresh(context.Background(), time.Time{}, now) {
		t.Fatal("three-day-old lists weren't refreshed")
	}
	if stale.listsNeedRefresh(context.Background(), now.Add(-time.Hour), now) {
		t.Fatal("refreshed again an hour after the last try")
	}
}
