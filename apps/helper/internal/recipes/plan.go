package recipes

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"path"
	"slices"
	"strings"
)

// Change is one thing applying the recipe would do.
type Change struct {
	Kind     StepKind
	Summary  string
	Packages []string // apt.install: only the missing ones
	Path     string   // file.write
	Content  string   // file.write: the full new content
	Previous *string  // file.write: the current content, nil if no file
	Mode     string   // file.write
	Timezone string   // timezone.set
	// FromTimezone is the zone before the change, for undo; "" if unknown.
	FromTimezone string
	Unit         string // service.*

	User   string   // user.*, ssh.key
	Groups []string // user.create, user.groups (only the missing ones)
	// Secret is the new account's password. Never hashed into the plan
	// fingerprint (which the browser sees), never journaled.
	Secret string `json:"-"`
	// AdminSecret is the admin password a step logs in with (MongoDB's),
	// kept like Secret: in memory for the job, never in the plan or journal.
	AdminSecret string `json:"-"`
	// Rule is a UFW rule ("allow 22/tcp"); FromRule is the rule it
	// replaces for the same port, "" if none, for undo.
	Rule     string
	FromRule string
	Hostname string // hostname.set
	// FromHostname is the name before, for undo.
	FromHostname string
	SizeMiB      int // swap.file
	// MakeDir (file.write): create the file's directory first.
	MakeDir bool
	// Owner (file.write): the account that owns the file (and a directory
	// MakeDir creates), for files in a user's home; "" is root.
	Owner string

	Version     string // go.install, node.install, pm2.install
	FromVersion string // go.install: the release replaced; node.install: the previous default
	Port        int    // ssh.port
	Database    string // *.database
	// NewUser, NewDatabase (*.database): which of the two to create.
	NewUser     bool
	NewDatabase bool

	Target string // file.symlink; nvim.install: the link to make; nvim.starter: which starter
	// Backup (nvim.starter) is where an existing config is moved first.
	Backup string
	// Settings (sysctl.set) to apply and FromSettings, their values before.
	Settings     map[string]string
	FromSettings map[string]string
	Domain       string // certbot.*
	Staging      bool   // certbot.cert
	URL          string // http.check
	Expect       int    // http.check

	// Domains (certbot.cert) are the names on the certificate, Domain
	// first; empty means just Domain.
	Domains []string
	// Expand (certbot.cert) adds names to a certificate already in use.
	// Undo keeps it: deleting it would break the names it already served.
	Expand bool
	// ConnectTo (http.check) sends the request to this address instead of
	// the URL's DNS answer, still checking the certificate for the URL's
	// name: the site is checked through this server's own Nginx.
	ConnectTo string
	// Insecure (http.check) skips the certificate check, for a staging
	// certificate browsers don't trust. Expect 0 accepts any answer but a
	// gateway error (the app behind Nginx isn't answering).
	Insecure bool
	// App (app.*) is the app being deployed or removed.
	App *AppChange `json:",omitempty"`
	// Container (database.container*) is the database container to start
	// or remove. Its password is Secret, never part of it.
	Container *ContainerChange `json:",omitempty"`
}

// BlockedError means the recipe can't run on this server as it is, for a
// reason the person must fix first (a conflicting package, no SSH key
// login yet). It is not a failure of the panel.
type BlockedError struct {
	Reason string
}

func (e *BlockedError) Error() string { return e.Reason }

// Plan is the result of planning a recipe: what would change, and what is
// already as the recipe wants it.
type Plan struct {
	RecipeID  string
	Changes   []Change
	Unchanged []string
	// Warnings are worth reading before applying, but don't stop it. Not
	// in the hash: they describe the server, they aren't changes to it.
	Warnings []string
}

// State is how much of a recipe the machine already matches.
type State string

// The recipe states. They are derived from a plan, never stored: a recipe is
// done when planning it finds nothing to change, so changes made outside the
// panel (by hand, by another tool) show up as they really are.
const (
	StateDone    State = "done"
	StatePartial State = "partial"
	StateTodo    State = "todo"
	// StateNeedsInput: the recipe has required inputs without defaults, so
	// there is nothing to compare until the user fills the form.
	StateNeedsInput State = "needs-input"
	// StateBlocked: planning found something that must change first.
	StateBlocked State = "blocked"
)

// Hash fingerprints the changes. Apply re-plans and refuses to run if the
// hash differs from the one the person previewed: the server changed in
// between, and they must see the new plan before anything happens.
func (p *Plan) Hash() string {
	b, _ := json.Marshal(struct {
		ID      string
		Changes []Change
	}{p.RecipeID, p.Changes})
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

// State derives the state of the plan.
func (p *Plan) State() State {
	switch {
	case len(p.Changes) == 0:
		return StateDone
	case len(p.Unchanged) > 0:
		return StatePartial
	}
	return StateTodo
}

// managedMarker heads every file the panel writes, so a person reading the
// file knows where it came from and that edits may be replaced.
func managedMarker(comment, recipeID string) string {
	return fmt.Sprintf("%s Managed by Panel (recipe %q). Edits here may be replaced.\n", comment, recipeID)
}

// defaultFileMode is what drop-in config files normally have.
const defaultFileMode = "0644"

// MakePlan works out what applying the recipe with these inputs would do.
// It only reads the machine, through the prober.
func MakePlan(ctx context.Context, r *Recipe, given map[string]any, probe Prober) (*Plan, error) {
	values, err := r.ResolveInputs(given)
	if err != nil {
		return nil, err
	}
	pl := &planner{ctx: ctx, recipe: r, values: values, probe: probe, plan: &Plan{RecipeID: r.ID}}
	for _, s := range r.Steps {
		if s.When != "" && !values[s.When].(bool) {
			continue
		}
		if err := pl.step(s); err != nil {
			return nil, err
		}
	}
	return pl.plan, nil
}

// planner carries what one planning run has read, so each probe runs once.
type planner struct {
	ctx       context.Context
	recipe    *Recipe
	values    Values
	probe     Prober
	plan      *Plan
	installed map[string]bool
}

func (pl *planner) step(s Step) error {
	switch s.Kind {
	case StepAptInstall:
		return pl.apt(s)
	case StepAptRemove:
		return pl.aptRemove(s)
	case StepGitConfig:
		return pl.gitConfig(s)
	case StepUserFile:
		return pl.userFile(s)
	case StepNvimInstall:
		return pl.nvimInstall(s)
	case StepNvimStarter:
		return pl.nvimStarter(s)
	case StepTimezoneSet:
		return pl.timezone(s)
	case StepFileWrite:
		return pl.file(s)
	case StepServiceEnable:
		enabled, err := pl.probe.UnitEnabled(pl.ctx, s.Unit)
		if err != nil {
			return err
		}
		if enabled {
			pl.unchanged(s.Unit + " already starts at boot")
		} else {
			pl.change(Change{Kind: s.Kind, Unit: s.Unit, Summary: "Start " + s.Unit + " now and at every boot"})
		}
		return nil
	case StepServiceReload, StepServiceRestart:
		pl.service(s)
		return nil
	case StepAptUpgrade:
		return pl.upgrade()
	case StepAptRepo:
		return pl.repo(s)
	case StepHostnameSet:
		return pl.hostname(s)
	case StepSwapFile:
		return pl.swap(s)
	case StepUserCreate:
		return pl.userCreate(s)
	case StepUserGroups:
		return pl.userGroups(s)
	case StepSSHKey:
		return pl.sshKey(s)
	case StepFirewallAllow, StepFirewallLimit:
		return pl.firewallRules(s)
	case StepFirewallEnable:
		return pl.firewallEnable()
	case StepGuardAdminUser:
		return pl.guardAdmin()
	case StepGuardSSHKeyLogin:
		return pl.guardKeyLogin()
	case StepGuardDockerIdle:
		return pl.guardDockerIdle()
	case StepGoInstall:
		return pl.goInstall(s)
	case StepNodeInstall:
		return pl.nodeInstall(s)
	case StepPM2Install:
		return pl.pm2Install(s)
	case StepPostgresDatabase, StepMariaDBDatabase, StepMySQLDatabase:
		return pl.database(s)
	case StepSSHPort:
		return pl.sshPort(s)
	}
	if ok, err := pl.stepMore(s); ok {
		return err
	}
	if ok, err := pl.stepTerminal(s); ok {
		return err
	}
	if ok, err := pl.stepDatabaseEngine(s); ok {
		return err
	}
	if ok, err := pl.stepVendorEngine(s); ok {
		return err
	}
	if ok, err := pl.stepSSHAccess(s); ok {
		return err
	}
	return fmt.Errorf("no planner for %q", s.Kind)
}

func (pl *planner) change(c Change)    { pl.plan.Changes = append(pl.plan.Changes, c) }
func (pl *planner) unchanged(s string) { pl.plan.Unchanged = append(pl.plan.Unchanged, s) }

func (pl *planner) warn(s string) { pl.plan.Warnings = append(pl.plan.Warnings, s) }

func (pl *planner) packages() (map[string]bool, error) {
	if pl.installed == nil {
		installed, err := pl.probe.InstalledPackages(pl.ctx)
		if err != nil {
			return nil, err
		}
		pl.installed = installed
	}
	return pl.installed, nil
}

func (pl *planner) apt(s Step) error {
	installed, err := pl.packages()
	if err != nil {
		return err
	}
	for _, c := range s.Conflicts {
		if installed[c] {
			return &BlockedError{Reason: conflictReason(c)}
		}
	}
	planApt(pl.plan, s, pl.values, installed)
	return nil
}

// dockerConflicts come from the distribution's own Docker. Removing them
// stops every running container, so the advice must never read as a
// casual "just remove it" on a server that is in use.
var dockerConflicts = []string{"docker.io", "docker-compose", "docker-doc", "podman-docker", "containerd", "runc"}

// conflictReason explains why a conflicting package blocks the recipe, and
// what removing it would cost.
func conflictReason(pkg string) string {
	if slices.Contains(dockerConflicts, pkg) {
		return fmt.Sprintf("Docker is already installed from your distribution's packages (%s), and this recipe would replace it with Docker's own. "+
			"Nothing here is wrong: if containers run on this server, keep it. Removing it stops every container until Docker is reinstalled. "+
			"Docker without sudo and the rest of the panel work with it as it is.", pkg)
	}
	return fmt.Sprintf("%s is installed, and it conflicts with what this recipe installs. If something on this server uses it, keep it: "+
		"removing it (sudo apt-get remove %s) stops whatever depends on it.", pkg, pkg)
}

func (pl *planner) file(s Step) error {
	if s.Optional {
		exists, err := pl.probe.DirExists(pl.ctx, path.Dir(s.Path))
		if err != nil {
			return err
		}
		if !exists {
			pl.unchanged(path.Dir(s.Path) + " doesn't exist, so " + path.Base(s.Path) + " isn't needed")
			return nil
		}
	}
	if s.Path == sshPasswordsFile {
		if err := pl.passwordsOffWarning(); err != nil {
			return err
		}
	}
	return planFile(pl.ctx, pl.plan, pl.recipe.ID, s, pl.values, pl.probe)
}

// expandPackages resolves {{ list }} entries into the chosen packages.
func expandPackages(s Step, values Values) []string {
	var out []string
	for _, p := range s.Packages {
		if name, ok := placeholderOnly(p); ok {
			switch v := values[name].(type) {
			case []string:
				out = append(out, v...)
			case string:
				out = append(out, v)
			}
			continue
		}
		out = append(out, p)
	}
	return out
}

func planApt(plan *Plan, s Step, values Values, installed map[string]bool) {
	var missing, present []string
	for _, p := range expandPackages(s, values) {
		if slices.Contains(missing, p) || slices.Contains(present, p) {
			continue
		}
		if installed[p] {
			present = append(present, p)
		} else {
			missing = append(missing, p)
		}
	}
	for _, p := range present {
		plan.Unchanged = append(plan.Unchanged, p+" is already installed")
	}
	if len(missing) > 0 {
		plan.Changes = append(plan.Changes, Change{
			Kind: s.Kind, Packages: missing, Summary: "Install " + strings.Join(missing, ", "),
		})
	}
}

func (pl *planner) timezone(s Step) error {
	want, err := Render(s.Timezone, pl.values)
	if err != nil {
		return err
	}
	current, err := pl.probe.Timezone(pl.ctx)
	if err != nil {
		return err
	}
	if sameZone(current, want) {
		pl.unchanged("The time zone is already " + want)
		return nil
	}
	// Minimal images (Docker's ubuntu, debian-slim) ship without the zone
	// files timedatectl links /etc/localtime to. Real servers have them, so
	// the install only shows up when it is needed.
	installed, err := pl.packages()
	if err != nil {
		return err
	}
	if !installed[tzdataPackage] {
		pl.change(Change{Kind: StepAptInstall, Packages: []string{tzdataPackage}, Summary: "Install " + tzdataPackage + " (the time zone files)"})
	}
	from := current
	if from == "" {
		from = "an unknown zone"
	}
	pl.change(Change{
		Kind: s.Kind, Timezone: want, FromTimezone: current,
		Summary: "Change the time zone from " + from + " to " + want,
	})
	return nil
}

// tzdataPackage holds /usr/share/zoneinfo on Debian and Ubuntu.
const tzdataPackage = "tzdata"

// utcNames are links to the same zone file; Debian installs link
// /etc/localtime to Etc/UTC while people type UTC.
var utcNames = []string{"UTC", "Etc/UTC", "Etc/UCT", "Etc/Universal", "Etc/Zulu", "UCT", "Universal", "Zulu"}

func sameZone(a, b string) bool {
	return a == b || (slices.Contains(utcNames, a) && slices.Contains(utcNames, b))
}

func planFile(ctx context.Context, plan *Plan, recipeID string, s Step, values Values, probe Prober) error {
	body, err := Render(s.Content, values)
	if err != nil {
		return err
	}
	return planWrite(ctx, plan, s, FileContent(recipeID, s, body), probe)
}

// planFileContent plans a file whose body the helper itself made (an apt
// source, a key), not rendered from the recipe.
func planFileContent(pl *planner, s Step, body string) error {
	return planWrite(pl.ctx, pl.plan, s, FileContent(pl.recipe.ID, s, body), pl.probe)
}

func planWrite(ctx context.Context, plan *Plan, s Step, content string, probe Prober) error {
	mode := s.Mode
	if mode == "" {
		mode = defaultFileMode
	}
	current, currentMode, exists, err := probe.ReadFile(ctx, s.Path)
	if err != nil {
		return err
	}
	if exists && string(current) == content && modeString(currentMode) == mode {
		plan.Unchanged = append(plan.Unchanged, s.Path+" is already up to date")
		return nil
	}
	change := Change{Kind: s.Kind, Path: s.Path, Content: content, Mode: mode, MakeDir: s.Parents, Summary: "Create " + s.Path}
	if exists {
		prev := string(current)
		change.Previous = &prev
		change.Summary = "Update " + s.Path
	}
	plan.Changes = append(plan.Changes, change)
	return nil
}

// FileContent is the exact bytes file.write puts on disk: the managed
// marker (unless the format has no comments) and the body, ending in one
// newline. The apply step and the planner share it so they can't disagree.
func FileContent(recipeID string, s Step, body string) string {
	body = strings.TrimRight(body, "\n") + "\n"
	switch s.Comment {
	case "none":
		return body
	case "":
		return managedMarker("#", recipeID) + body
	}
	return managedMarker(s.Comment, recipeID) + body
}

func modeString(m fs.FileMode) string {
	return fmt.Sprintf("%04o", uint32(m.Perm()))
}

// aptRemove plans removing packages that are installed. apt also removes
// whatever depends on a removed package; when that is anything more than
// what the step names, the plan is blocked, since those belong to other
// software (Ubuntu's ubuntu-server depends on curl, git and tmux).
func (pl *planner) aptRemove(s Step) error {
	installed, err := pl.packages()
	if err != nil {
		return err
	}
	var present []string
	for _, p := range expandPackages(s, pl.values) {
		switch {
		case slices.Contains(present, p):
		case installed[p]:
			present = append(present, p)
		default:
			pl.unchanged(p + " isn't installed")
		}
	}
	if len(present) == 0 {
		return nil
	}
	removes, err := pl.probe.SimulateRemove(pl.ctx, present)
	if err != nil {
		return err
	}
	if extra := slices.DeleteFunc(slices.Clone(removes), func(p string) bool { return slices.Contains(present, p) }); len(extra) > 0 {
		return &BlockedError{Reason: fmt.Sprintf("Removing %s would also remove %s, which other software on this server needs, so it stays installed.",
			strings.Join(present, ", "), strings.Join(extra, ", "))}
	}
	pl.change(Change{Kind: StepAptRemove, Packages: present,
		Summary: "Remove " + strings.Join(present, ", ") + " (settings files you edited stay)"})
	return nil
}
