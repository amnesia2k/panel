// Package recipes loads the setup recipes built into the helper and turns a
// recipe plus the user's inputs into a plan: the exact changes applying it
// would make, worked out without changing anything.
//
// Recipes are data, not code (PLAN.md 5.1): a recipe can only use the step
// kinds defined here, and can only insert validated input values into them.
// They are compiled into the helper binary (catalog/*.yaml via go:embed), so
// the signed release is what vouches for them and nothing on disk can alter
// one.
package recipes

import (
	"bytes"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"path"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"

	"go.yaml.in/yaml/v3"
)

//go:embed catalog/*.yaml
var catalogFS embed.FS

// Recipe is one setup task, as written in catalog/<id>.yaml.
type Recipe struct {
	ID          string `yaml:"id"`
	Title       string `yaml:"title"`
	Description string `yaml:"description"`
	Group       string `yaml:"group"`
	// Setup marks a recipe root may apply in setup mode (PLAN.md: a fresh
	// server's first login), which is only the one that creates an admin.
	Setup bool `yaml:"setup"`
	// Instance marks a recipe applied once per thing (a site, an app) rather
	// than once per server: the catalog doesn't judge its state.
	Instance bool `yaml:"instance"`
	// NoVerify skips planning again after a job: an app's plan asks the
	// repository for its newest commit, and a push during the deploy must
	// not undo a deploy that worked. Its own health check is the proof.
	// Deleting an app skips it too: with the record gone, planning again
	// can only say "no app named ...", and each step fails on its own when
	// PM2 or Compose doesn't stop the app.
	NoVerify bool `yaml:"no_verify"`
	// DoneWithAdmin judges the recipe done whenever the server has an admin
	// account besides root, however it was made. Without it, the admin-user
	// recipe asked for input forever on a server whose admin was created
	// in the terminal: it has a required username, so with no job in the
	// journal there was nothing to plan against.
	DoneWithAdmin bool `yaml:"done_with_admin"`
	// SetUpWhen judges the recipe done when the software is already on the
	// server in any form, not only the one the recipe installs. Docker from
	// Ubuntu's docker.io, or Docker's own packages set up by hand, showed as
	// blocked with a warning, though nothing was wrong and nothing was needed.
	SetUpWhen *SetUpWhen `yaml:"set_up_when"`
	// PerPerson marks a recipe applied for one account at a time: the
	// catalog shows it done for the accounts that already have it.
	PerPerson *PerPerson `yaml:"per_person"`
	// ListedWhen hides the recipe from the catalog unless one of these
	// packages is installed. The switch from docker.io only means something
	// on a server that has docker.io; elsewhere it would sit there blocked.
	ListedWhen []string `yaml:"listed_when"`
	Inputs     []Input  `yaml:"inputs"`
	Steps      []Step   `yaml:"steps"`
}

// SetUpWhen lists what counts as the software being there already: any one
// installed package, systemd unit or file is enough.
type SetUpWhen struct {
	Packages []string `yaml:"packages"`
	Units    []string `yaml:"units"`
	// Files are absolute paths, for software that isn't a package: Go
	// unpacked into /usr/local/go by hand, PM2 installed with npm -g.
	Files []string `yaml:"files"`
	// Extras are packages the recipe adds on top of the software (pip and
	// venv next to Python); the note names the missing ones.
	Extras []string `yaml:"extras"`
	// Note is added to the "already set up" message: what to know before
	// relying on the copy that is there.
	Note string `yaml:"note"`
}

// Input is one field of the recipe's form.
type Input struct {
	Name    string    `yaml:"name"`
	Label   string    `yaml:"label"`
	Help    string    `yaml:"help"`
	Type    InputType `yaml:"type"`
	Default any       `yaml:"default"`
	// Options for choice and choices inputs.
	Options []string `yaml:"options"`
	// Bounds for integer inputs.
	Min *int `yaml:"min"`
	Max *int `yaml:"max"`
}

// Step is one change. Only the fields its kind takes may be set; Validate
// rejects the rest, so a typo can't silently do nothing.
type Step struct {
	Kind StepKind `yaml:"kind"`
	// When names a bool input: the step only runs if it is true.
	When string `yaml:"when"`

	Packages []string `yaml:"packages"` // apt.install
	// Conflicts are packages that must not be installed for apt.install to
	// run (Docker's packages clash with the distribution's docker.io).
	Conflicts []string `yaml:"conflicts"`
	Timezone  string   `yaml:"timezone"` // timezone.set
	Path      string   `yaml:"path"`     // file.write
	Content   string   `yaml:"content"`  // file.write
	Mode      string   `yaml:"mode"`     // file.write, octal, default 0644
	// Comment is the file's comment prefix for the "managed by Panel"
	// marker, default "#"; "none" for formats without comments (JSON).
	Comment string `yaml:"comment"`
	// Optional (file.write): skip the step when the directory is missing,
	// for settings of programs that may not be installed (cloud-init).
	Optional bool `yaml:"optional"`
	// Parents (file.write): create the directory if it is missing, for
	// programs that read a file in a folder they don't ship (/etc/docker).
	Parents bool   `yaml:"parents"`
	Unit    string `yaml:"unit"` // service.*

	// The fields below each take exactly one {{ input }} of a fixed type.
	User     string `yaml:"user"`     // user.*, ssh.key: a username input
	Password string `yaml:"password"` // user.create: a password input
	Key      string `yaml:"key"`      // ssh.key: an sshkey input
	Hostname string `yaml:"hostname"` // hostname.set: a hostname input
	Size     string `yaml:"size"`     // swap.file: an integer input, MiB

	Groups []string `yaml:"groups"` // user.create, user.groups: literal group names
	// Ports (firewall.*): "ssh" (every port sshd listens on), "panel" (the
	// panel's own port), or a literal "443/tcp".
	Ports []string `yaml:"ports"`
	Repo  string   `yaml:"repo"` // apt.repo: a repository built into the helper

	// Version (go.install, node.install): a choice input of versions.
	Version string `yaml:"version"`
	// Database (postgres.database, mariadb.database): an identifier input;
	// user is then an identifier input too, the database account.
	Database string `yaml:"database"`

	Target string `yaml:"target"` // file.symlink: what the link points at
	// Settings (sysctl.set): kernel setting → literal value or {{ integer }}.
	Settings map[string]string `yaml:"settings"`
	Domain   string            `yaml:"domain"`  // certbot.*, dns.check: a hostname input
	Webroot  string            `yaml:"webroot"` // certbot.cert: a literal web folder
	Staging  string            `yaml:"staging"` // certbot.cert: a bool input (Let's Encrypt's test CA)
	URL      string            `yaml:"url"`     // http.check: http(s) URL, hostname/port inputs only
	Expect   int               `yaml:"expect"`  // http.check: the status code wanted
}

// StepKind names a primitive step.
type StepKind string

// The step kinds recipes can use. Each is a fixed, validated operation in
// the helper; adding one is a code change and a review, adding a recipe is not.
const (
	StepAptInstall StepKind = "apt.install"
	// StepAptRemove removes packages, never taking others with them: the
	// plan is blocked when apt would also remove something else.
	StepAptRemove     StepKind = "apt.remove"
	StepTimezoneSet   StepKind = "timezone.set"
	StepFileWrite     StepKind = "file.write"
	StepServiceEnable StepKind = "service.enable"
	// StepServiceReload and StepServiceRestart only run when an earlier
	// step of the same plan changed something, and only if the service is
	// running. ssh.service is checked with sshd -t first.
	StepServiceReload  StepKind = "service.reload"
	StepServiceRestart StepKind = "service.restart"
	StepAptUpgrade     StepKind = "apt.upgrade"
	StepAptRepo        StepKind = "apt.repo"
	StepHostnameSet    StepKind = "hostname.set"
	StepSwapFile       StepKind = "swap.file"
	StepUserCreate     StepKind = "user.create"
	StepUserGroups     StepKind = "user.groups"
	StepSSHKey         StepKind = "ssh.key"
	StepFirewallAllow  StepKind = "firewall.allow"
	StepFirewallLimit  StepKind = "firewall.limit"
	StepFirewallEnable StepKind = "firewall.enable"
	// Guards change nothing: they stop the plan when applying it could lock
	// the person out (PLAN.md 5.5).
	StepGuardAdminUser   StepKind = "guard.admin-user"
	StepGuardSSHKeyLogin StepKind = "guard.ssh-key-login"
	// StepGuardDockerIdle stops a plan that would restart Docker (earlier
	// changes, then service.restart docker.service) while containers run:
	// the restart would restart them too.
	StepGuardDockerIdle StepKind = "guard.docker-idle"
	// StepDockerSwitch replaces the distribution's docker.io with Docker's
	// own packages, stopping and starting the running containers around it.
	StepDockerSwitch StepKind = "docker.switch"

	// StepGoInstall installs an official Go release into /usr/local/go.
	StepGoInstall StepKind = "go.install"
	// StepNodeInstall installs nvm (built into the helper) for a user, then
	// a Node.js line through it, as that user. It plans nvm.install and the
	// shell profile lines too.
	StepNodeInstall StepKind = "node.install"
	StepNvmInstall  StepKind = "nvm.install"
	// StepPM2Install installs PM2 under the user's default Node, with
	// pm2-logrotate, and a systemd unit that starts it at boot as the user.
	StepPM2Install StepKind = "pm2.install"
	// StepPostgresDatabase and StepMariaDBDatabase create a database and an
	// account that owns it, only reachable from this server.
	StepPostgresDatabase StepKind = "postgres.database"
	StepMariaDBDatabase  StepKind = "mariadb.database"

	StepFileSymlink StepKind = "file.symlink"
	// StepFileRemove deletes a file the panel wrote (it has the marker).
	StepFileRemove StepKind = "file.remove"
	StepDirEnsure  StepKind = "dir.ensure"
	// StepSysctlSet applies kernel settings now; a file.write to
	// /etc/sysctl.d keeps them after a reboot (the planner adds it).
	StepSysctlSet StepKind = "sysctl.set"
	// StepNginxTest and StepNginxReload run after an earlier change, like
	// service.reload: nginx -t, then (reload) a reload of nginx.service.
	StepNginxTest   StepKind = "nginx.test"
	StepNginxReload StepKind = "nginx.reload"
	StepCertbotCert StepKind = "certbot.cert"
	// StepCertbotDelete can't be undone: a deleted certificate is gone.
	StepCertbotDelete StepKind = "certbot.delete"
	// StepHTTPCheck runs after the changes; a wrong answer fails the job,
	// so everything before it is rolled back.
	StepHTTPCheck StepKind = "http.check"
	// StepDNSCheck is a guard: the domain must point at this server.
	StepDNSCheck StepKind = "dns.check"

	// StepNginxSite plans a whole site from the site recipe's form: vhost,
	// certificate, link, reloads and a check (site.go). Its inputs are read
	// by name, so the recipe must declare exactly siteInputTypes.
	StepNginxSite StepKind = "nginx.site"
	// StepNginxSiteRemove takes a managed site away (site-remove).
	StepNginxSiteRemove StepKind = "nginx.site-remove"
	// StepFileUnlink removes a symlink. Planned by the site steps only.
	StepFileUnlink StepKind = "file.unlink"
	// StepNginxSiteRenew renews a managed site's certificate now
	// (site-renew).
	StepNginxSiteRenew StepKind = "nginx.site-renew"
	// StepSiteAuth writes a protected site's password file, hashing the
	// password while applying. Planned by nginx.site only.
	StepSiteAuth StepKind = "site.auth"
	// StepCertbotRenew renews one certificate. Planned by site-renew only.
	StepCertbotRenew StepKind = "certbot.renew"
	// StepCertbotInstall has certbot's nginx plugin put a certificate in a
	// site's vhost (the HTTPS lines and the http:// redirect), as
	// `certbot --nginx` does for a site set up by hand. Undo puts the file
	// back as it was. Planned by nginx.site only.
	StepCertbotInstall StepKind = "certbot.install"
)

var (
	idPattern        = regexp.MustCompile(`^[a-z][a-z0-9-]{1,40}$`)
	inputNamePattern = regexp.MustCompile(`^[a-z][a-z0-9_]{0,30}$`)
	// Debian package names (Debian policy 5.6.1), lower case only.
	packagePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9+.-]{1,62}$`)
	unitPattern    = regexp.MustCompile(`^[a-zA-Z0-9@._-]{1,80}\.(service|timer|socket)$`)
	modePattern    = regexp.MustCompile(`^0[0-7]{3}$`)
	groupPattern   = regexp.MustCompile(`^[a-z_][a-z0-9_-]{0,31}$`)
	portPattern    = regexp.MustCompile(`^([0-9]{1,5})/(tcp|udp)$`)
)

// writablePrefixes are the only directories file.write may touch. Each is a
// drop-in directory, so the panel adds its own file next to the user's
// instead of editing theirs (PLAN.md 5.2). Grow this list deliberately.
var writablePrefixes = []string{
	"/etc/apt/apt.conf.d/",
	"/etc/sysctl.d/",
	"/etc/ssh/sshd_config.d/",
	"/etc/fail2ban/jail.d/",
	"/etc/systemd/system/",
	// Drop-ins that set how a database starts (Phase 7.2): MongoDB's
	// logins and Memcached's memory, without editing the packages' files.
	"/etc/systemd/system/mongod.service.d/",
	"/etc/systemd/system/memcached.service.d/",
	// Phase 7.5: the search engines' and InfluxDB's address (and start
	// time) by drop-in, and ClickHouse's address and memory share in its
	// own drop-in folder, never in the packages' files.
	"/etc/systemd/system/elasticsearch.service.d/",
	"/etc/systemd/system/opensearch.service.d/",
	"/etc/systemd/system/influxdb.service.d/",
	"/etc/clickhouse-server/config.d/",
	"/etc/apt/keyrings/",
	"/etc/apt/sources.list.d/",
	"/etc/docker/",
	"/etc/cloud/cloud.cfg.d/",
	"/etc/profile.d/",
	"/etc/nginx/sites-available/",
	"/etc/nginx/conf.d/",
}

// symlinkPrefixes are where file.symlink may make links, and
// symlinkTargets what they may point at: Nginx's enable-a-site pattern.
var (
	symlinkPrefixes = []string{"/etc/nginx/sites-enabled/"}
	symlinkTargets  = []string{"/etc/nginx/sites-available/"}
	// dirPrefixes are where dir.ensure may make folders: web roots.
	dirPrefixes = []string{"/var/www/", "/srv/"}
)

// Catalog is every recipe built into the helper, by id.
type Catalog struct {
	recipes map[string]*Recipe
}

// LoadCatalog parses and validates the built-in recipes. An invalid recipe
// is a build error, caught by the tests, never a runtime surprise.
func LoadCatalog() (*Catalog, error) {
	return loadFrom(catalogFS, "catalog")
}

func loadFrom(fsys fs.FS, dir string) (*Catalog, error) {
	entries, err := fs.ReadDir(fsys, dir)
	if err != nil {
		return nil, err
	}
	c := &Catalog{recipes: map[string]*Recipe{}}
	for _, e := range entries {
		if e.IsDir() || path.Ext(e.Name()) != ".yaml" {
			continue
		}
		data, err := fs.ReadFile(fsys, path.Join(dir, e.Name()))
		if err != nil {
			return nil, err
		}
		r, err := Parse(data)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", e.Name(), err)
		}
		if want := strings.TrimSuffix(e.Name(), ".yaml"); r.ID != want {
			return nil, fmt.Errorf("%s: id %q must match the file name", e.Name(), r.ID)
		}
		c.recipes[r.ID] = r
	}
	return c, nil
}

// Get returns a recipe by id.
func (c *Catalog) Get(id string) (*Recipe, bool) {
	r, ok := c.recipes[id]
	return r, ok
}

// All returns the recipes sorted by group, then id, for a stable catalog.
func (c *Catalog) All() []*Recipe {
	out := make([]*Recipe, 0, len(c.recipes))
	for _, r := range c.recipes {
		out = append(out, r)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Group != out[j].Group {
			return out[i].Group < out[j].Group
		}
		return out[i].ID < out[j].ID
	})
	return out
}

// Parse decodes one recipe strictly (unknown fields are errors) and
// validates it.
func Parse(data []byte) (*Recipe, error) {
	dec := yaml.NewDecoder(bytes.NewReader(data))
	dec.KnownFields(true)
	var r Recipe
	if err := dec.Decode(&r); err != nil {
		return nil, fmt.Errorf("decode: %w", err)
	}
	if err := r.Validate(); err != nil {
		return nil, err
	}
	return &r, nil
}

// Validate checks everything that can be checked without inputs: ids, input
// definitions and defaults, step fields, paths, and that every placeholder
// names a declared input of a type allowed there.
func (r *Recipe) Validate() error {
	if !idPattern.MatchString(r.ID) {
		return fmt.Errorf("id %q: lower-case letters, digits and dashes", r.ID)
	}
	if r.Title == "" || r.Group == "" {
		return errors.New("title and group are required")
	}
	for _, p := range r.ListedWhen {
		if !packagePattern.MatchString(p) {
			return fmt.Errorf("listed_when: %q isn't a package name", p)
		}
	}
	if r.SetUpWhen != nil {
		for _, p := range r.SetUpWhen.Packages {
			if !packagePattern.MatchString(p) {
				return fmt.Errorf("set_up_when: %q isn't a package name", p)
			}
		}
		for _, u := range r.SetUpWhen.Units {
			if !unitPattern.MatchString(u) {
				return fmt.Errorf("set_up_when: %q isn't a unit name", u)
			}
		}
		for _, f := range r.SetUpWhen.Files {
			if !path.IsAbs(f) || path.Clean(f) != f || strings.Contains(f, "{{") {
				return fmt.Errorf("set_up_when: file %q must be an absolute, clean path", f)
			}
		}
		for _, p := range r.SetUpWhen.Extras {
			if !packagePattern.MatchString(p) {
				return fmt.Errorf("set_up_when: %q isn't a package name", p)
			}
		}
	}
	inputs := map[string]*Input{}
	for i := range r.Inputs {
		in := &r.Inputs[i]
		if err := in.validate(); err != nil {
			return fmt.Errorf("input %q: %w", in.Name, err)
		}
		if _, dup := inputs[in.Name]; dup {
			return fmt.Errorf("input %q declared twice", in.Name)
		}
		inputs[in.Name] = in
	}
	if r.PerPerson != nil {
		if err := r.PerPerson.validate(inputs); err != nil {
			return err
		}
	}
	if len(r.Steps) == 0 {
		return errors.New("a recipe needs at least one step")
	}
	sysctls := 0
	for i, s := range r.Steps {
		if err := s.validate(inputs); err != nil {
			return fmt.Errorf("step %d (%s): %w", i+1, s.Kind, err)
		}
		if s.Kind == StepSysctlSet {
			sysctls++
		}
	}
	// One sysctl.d file per recipe, named after it.
	if sysctls > 1 {
		return errors.New("a recipe can have one sysctl.set step")
	}
	return nil
}

func (s Step) validate(inputs map[string]*Input) error {
	if s.When != "" {
		in, ok := inputs[s.When]
		if !ok || in.Type != InputBool {
			return fmt.Errorf("when: %q must name a bool input", s.When)
		}
	}
	fields, ok := allowedFields[s.Kind]
	if !ok {
		return fmt.Errorf("unknown step kind %q", s.Kind)
	}
	set := map[string]bool{
		"packages": len(s.Packages) > 0, "conflicts": len(s.Conflicts) > 0, "timezone": s.Timezone != "",
		"path": s.Path != "", "content": s.Content != "", "mode": s.Mode != "", "comment": s.Comment != "",
		"optional": s.Optional, "parents": s.Parents, "unit": s.Unit != "",
		"user": s.User != "", "password": s.Password != "", "key": s.Key != "", "hostname": s.Hostname != "",
		"size": s.Size != "", "groups": len(s.Groups) > 0, "ports": len(s.Ports) > 0, "repo": s.Repo != "",
		"version": s.Version != "", "database": s.Database != "",
		"target": s.Target != "", "settings": len(s.Settings) > 0, "domain": s.Domain != "", "webroot": s.Webroot != "",
		"staging": s.Staging != "", "url": s.URL != "", "expect": s.Expect != 0,
	}
	for field, isSet := range set {
		if isSet && !slices.Contains(fields, field) {
			return fmt.Errorf("%s doesn't take %q", s.Kind, field)
		}
	}

	switch s.Kind {
	case StepAptInstall, StepAptRemove:
		if len(s.Packages) == 0 {
			return errors.New("packages is required")
		}
		for _, p := range s.Conflicts {
			if !packagePattern.MatchString(p) {
				return fmt.Errorf("conflicts: %q isn't a package name", p)
			}
		}
		for _, p := range s.Packages {
			if name, isRef := placeholderOnly(p); isRef {
				in, ok := inputs[name]
				if !ok || (in.Type != InputChoices && in.Type != InputChoice) {
					return fmt.Errorf("packages: {{ %s }} must name a choice or choices input", name)
				}
				for _, opt := range in.Options {
					if !packagePattern.MatchString(opt) {
						return fmt.Errorf("packages: option %q of input %q isn't a package name", opt, name)
					}
				}
				continue
			}
			if !packagePattern.MatchString(p) {
				return fmt.Errorf("packages: %q isn't a package name", p)
			}
		}
	case StepTimezoneSet:
		if err := checkPlaceholders(s.Timezone, inputs); err != nil {
			return err
		}
	case StepFileWrite:
		if err := checkWritablePath(s.Path); err != nil {
			return err
		}
		if s.Content == "" {
			return errors.New("content is required")
		}
		if s.Mode != "" && !modePattern.MatchString(s.Mode) {
			return fmt.Errorf("mode %q: four octal digits, like 0644", s.Mode)
		}
		if strings.ContainsAny(s.Comment, "\n\r") {
			return errors.New("comment must be one line")
		}
		if err := checkPlaceholders(s.Content, inputs); err != nil {
			return err
		}
	case StepServiceEnable, StepServiceReload, StepServiceRestart:
		if !unitPattern.MatchString(s.Unit) {
			return fmt.Errorf("unit %q isn't a unit name", s.Unit)
		}
	case StepAptRepo:
		if _, ok := aptRepos[s.Repo]; !ok {
			return fmt.Errorf("repo %q isn't a repository the helper knows", s.Repo)
		}
	case StepHostnameSet:
		return requireRef("hostname", s.Hostname, inputs, InputHostname)
	case StepSwapFile:
		return requireRef("size", s.Size, inputs, InputInteger)
	case StepUserCreate:
		if err := requireRef("user", s.User, inputs, InputUsername); err != nil {
			return err
		}
		if err := requireRef("password", s.Password, inputs, InputPassword); err != nil {
			return err
		}
		return checkGroups(s.Groups, false)
	case StepUserGroups:
		if err := requireRef("user", s.User, inputs, InputUsername); err != nil {
			return err
		}
		return checkGroups(s.Groups, true)
	case StepSSHKey:
		if err := requireRef("user", s.User, inputs, InputUsername); err != nil {
			return err
		}
		return requireRef("key", s.Key, inputs, InputSSHKey)
	case StepFirewallAllow, StepFirewallLimit:
		if len(s.Ports) == 0 {
			return errors.New("ports is required")
		}
		for _, p := range s.Ports {
			if err := checkPortSpec(p); err != nil {
				return err
			}
		}
	case StepGoInstall:
		return requireVersions("version", s.Version, inputs, func(v string) bool { _, ok := goReleases[v]; return ok })
	case StepNodeInstall:
		if err := requireRef("user", s.User, inputs, InputUsername); err != nil {
			return err
		}
		return requireVersions("version", s.Version, inputs, func(v string) bool { return nodeLinePattern.MatchString(v) })
	case StepPM2Install:
		return requireRef("user", s.User, inputs, InputUsername)
	case StepPostgresDatabase, StepMariaDBDatabase, StepMySQLDatabase:
		if err := requireRef("database", s.Database, inputs, InputIdentifier); err != nil {
			return err
		}
		if err := requireRef("user", s.User, inputs, InputIdentifier); err != nil {
			return err
		}
		return requireRef("password", s.Password, inputs, InputPassword)
	default:
		return s.validateMore(inputs)
	}
	if s.Kind != StepFileWrite && (s.Optional || s.Parents) {
		return errors.New("optional and parents are for file.write")
	}
	return nil
}

// allowedFields lists what each step kind takes.
var allowedFields = map[StepKind][]string{
	StepAptInstall:              {"packages", "conflicts"},
	StepAptRemove:               {"packages"},
	StepGitConfig:               {"user", "settings"},
	StepUserFile:                {"user", "path", "content", "mode", "comment"},
	StepNvimInstall:             {"version"},
	StepNvimStarter:             {"user", "repo"},
	StepTimezoneSet:             {"timezone"},
	StepFileWrite:               {"path", "content", "mode", "comment", "optional", "parents"},
	StepServiceEnable:           {"unit"},
	StepServiceReload:           {"unit"},
	StepServiceRestart:          {"unit"},
	StepAptUpgrade:              {},
	StepAptRepo:                 {"repo"},
	StepHostnameSet:             {"hostname"},
	StepSwapFile:                {"size"},
	StepUserCreate:              {"user", "password", "groups"},
	StepUserGroups:              {"user", "groups"},
	StepSSHKey:                  {"user", "key"},
	StepFirewallAllow:           {"ports"},
	StepFirewallLimit:           {"ports"},
	StepFirewallEnable:          {},
	StepGuardAdminUser:          {},
	StepGuardSSHKeyLogin:        {},
	StepGuardDockerIdle:         {},
	StepDockerSwitch:            {},
	StepGoInstall:               {"version"},
	StepNodeInstall:             {"user", "version"},
	StepPM2Install:              {"user"},
	StepPostgresDatabase:        {"database", "user", "password"},
	StepMariaDBDatabase:         {"database", "user", "password"},
	StepFileSymlink:             {"path", "target"},
	StepFileRemove:              {"path"},
	StepDirEnsure:               {"path", "mode", "user"},
	StepSysctlSet:               {"settings"},
	StepNginxTest:               {},
	StepNginxReload:             {},
	StepCertbotCert:             {"domain", "webroot", "staging"},
	StepCertbotDelete:           {"domain"},
	StepHTTPCheck:               {"url", "expect"},
	StepDNSCheck:                {"domain"},
	StepNginxSite:               {},
	StepNginxSiteRemove:         {},
	StepNginxSiteRenew:          {},
	StepAppDeploy:               {},
	StepAppRemove:               {},
	StepPostgresInstall:         {"version"},
	StepDatabaseContainer:       {},
	StepDatabaseContainerRemove: {},
}

// requireVersions checks a field is one {{ choice }} input whose options
// all pass known: a recipe can only offer versions the helper can install.
func requireVersions(field, value string, inputs map[string]*Input, known func(string) bool) error {
	if err := requireRef(field, value, inputs, InputChoice); err != nil {
		return err
	}
	for _, o := range inputs[refName(value)].Options {
		if !known(o) {
			return fmt.Errorf("%s: %q isn't a version the helper can install", field, o)
		}
	}
	return nil
}

// requireRef checks that a field is exactly one {{ input }} of the given
// type. These fields never take literal text: a recipe can't hard-code a
// user or a password.
func requireRef(field, value string, inputs map[string]*Input, want InputType) error {
	name, ok := placeholderOnly(value)
	if !ok {
		return fmt.Errorf("%s must be a single {{ input }}", field)
	}
	in, found := inputs[name]
	if !found || in.Type != want {
		return fmt.Errorf("%s: {{ %s }} must name a %s input", field, name, want)
	}
	return nil
}

func checkGroups(groups []string, required bool) error {
	if required && len(groups) == 0 {
		return errors.New("groups is required")
	}
	for _, g := range groups {
		if !groupPattern.MatchString(g) {
			return fmt.Errorf("groups: %q isn't a group name", g)
		}
	}
	return nil
}

func checkPortSpec(p string) error {
	if p == "ssh" || p == "panel" {
		return nil
	}
	m := portPattern.FindStringSubmatch(p)
	if m == nil {
		return fmt.Errorf("ports: %q must be ssh, panel or like 443/tcp", p)
	}
	if n, _ := strconv.Atoi(m[1]); n < 1 || n > 65535 {
		return fmt.Errorf("ports: %q is out of range", p)
	}
	return nil
}

// checkWritablePath allows only a literal, clean, absolute path directly
// inside one of the drop-in directories. Paths never come from inputs.
func checkWritablePath(p string) error {
	if strings.Contains(p, "{{") {
		return errors.New("path can't use inputs")
	}
	if !path.IsAbs(p) || path.Clean(p) != p {
		return fmt.Errorf("path %q must be absolute and clean", p)
	}
	dir := path.Dir(p) + "/"
	if !slices.Contains(writablePrefixes, dir) {
		return fmt.Errorf("path %q is outside the directories the panel may write", p)
	}
	return nil
}
