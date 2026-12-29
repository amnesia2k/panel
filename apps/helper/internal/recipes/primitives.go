package recipes

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/netip"
	"path"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
)

var (
	// sysctlKeyPattern is a dotted kernel setting, like net.core.somaxconn.
	sysctlKeyPattern = regexp.MustCompile(`^[a-z0-9_]+(\.[a-z0-9_-]+)+$`)
	// sysctlValuePattern: numbers, separated by spaces (ip_local_port_range).
	sysctlValuePattern = regexp.MustCompile(`^[0-9]+( [0-9]+){0,3}$`)
)

// Commands of the web steps.
const (
	nginxBin   = "/usr/sbin/nginx"
	certbotBin = "/usr/bin/certbot"
	sysctlBin  = "/usr/sbin/sysctl"
	nginxUnit  = "nginx.service"
)

// letsencryptLive is where certbot keeps each certificate's current files.
const letsencryptLive = "/etc/letsencrypt/live/"

// validateMore checks the step kinds added after the first recipes.
func (s Step) validateMore(inputs map[string]*Input) error {
	if isTerminalStep(s.Kind) {
		return validateTerminal(s, inputs)
	}
	if isDatabaseEngineStep(s.Kind) {
		return validateDatabaseEngine(s, inputs)
	}
	if isVendorEngineStep(s.Kind) {
		return validateVendorEngine(s, inputs)
	}
	if isSSHAccessStep(s.Kind) {
		return validateSSHAccess(s, inputs)
	}
	switch s.Kind {
	case StepNginxSite:
		return checkInputSet(inputs, siteInputTypes)
	case StepPanelDomain:
		return checkInputSet(inputs, panelDomainInputTypes)
	case StepNginxSiteRemove:
		return checkInputSet(inputs, siteRemoveInputTypes)
	case StepNginxSiteRenew:
		return checkInputSet(inputs, siteRenewInputTypes)
	case StepAppDeploy:
		if err := checkInputSet(inputs, appInputTypes); err != nil {
			return err
		}
		return checkAppChoices(inputs)
	case StepAppRemove:
		return checkInputSet(inputs, appRemoveInputTypes)
	case StepPostgresInstall:
		return requireVersions("version", s.Version, inputs, knownPostgresVersion)
	case StepDatabaseContainer:
		return checkContainerInputs(inputs)
	case StepDatabaseContainerRemove:
		return checkInputSet(inputs, containerRemoveInputTypes)
	case StepFileSymlink:
		if err := checkLiteralPath(s.Path, symlinkPrefixes); err != nil {
			return err
		}
		return checkLiteralPath(s.Target, symlinkTargets)
	case StepFileRemove:
		return checkWritablePath(s.Path)
	case StepDirEnsure:
		if err := checkLiteralPath(s.Path, dirPrefixes); err != nil {
			return err
		}
		if !modePattern.MatchString(s.Mode) {
			return fmt.Errorf("mode %q: four octal digits, like 0755", s.Mode)
		}
		if s.User != "" {
			return requireRef("user", s.User, inputs, InputUsername)
		}
	case StepGitConfig, StepUserFile:
		return validateUserSettings(s, inputs)
	case StepNvimInstall, StepNvimStarter:
		return validateNeovim(s, inputs)
	case StepSysctlSet:
		if len(s.Settings) == 0 {
			return errors.New("settings is required")
		}
		for k, v := range s.Settings {
			if !sysctlKeyPattern.MatchString(k) {
				return fmt.Errorf("settings: %q isn't a kernel setting name", k)
			}
			if name, isRef := placeholderOnly(v); isRef {
				if in, ok := inputs[name]; !ok || in.Type != InputInteger {
					return fmt.Errorf("settings: {{ %s }} must name an integer input", name)
				}
			} else if !sysctlValuePattern.MatchString(v) {
				return fmt.Errorf("settings: %q must be numbers", v)
			}
		}
	case StepCertbotCert:
		if err := requireRef("domain", s.Domain, inputs, InputHostname); err != nil {
			return err
		}
		if err := checkLiteralPath(s.Webroot, dirPrefixes); err != nil {
			return err
		}
		if s.Staging != "" {
			return requireRef("staging", s.Staging, inputs, InputBool)
		}
	case StepCertbotDelete, StepDNSCheck:
		return requireRef("domain", s.Domain, inputs, InputHostname)
	case StepHTTPCheck:
		if !strings.HasPrefix(s.URL, "http://") && !strings.HasPrefix(s.URL, "https://") {
			return errors.New("url must start with http:// or https://")
		}
		for _, m := range placeholderPattern.FindAllStringSubmatch(s.URL, -1) {
			if in, ok := inputs[m[1]]; !ok || (in.Type != InputHostname && in.Type != InputPort) {
				return fmt.Errorf("url: {{ %s }} must name a hostname or port input", m[1])
			}
		}
		if s.Expect < 100 || s.Expect > 599 {
			return errors.New("expect must be an HTTP status code")
		}
	}
	return nil
}

// checkLiteralPath allows a clean absolute path below one of prefixes.
func checkLiteralPath(p string, prefixes []string) error {
	if strings.Contains(p, "{{") {
		return errors.New("paths can't use inputs")
	}
	if !path.IsAbs(p) || path.Clean(p) != p {
		return fmt.Errorf("path %q must be absolute and clean", p)
	}
	for _, pre := range prefixes {
		if strings.HasPrefix(p, pre) && len(p) > len(pre) {
			return nil
		}
	}
	return fmt.Errorf("path %q is outside %s", p, strings.Join(prefixes, ", "))
}

// stepMore plans the kinds validateMore checks.
func (pl *planner) stepMore(s Step) (bool, error) {
	switch s.Kind {
	case StepFileSymlink:
		return true, pl.symlink(s)
	case StepFileRemove:
		return true, pl.fileRemove(s)
	case StepDirEnsure:
		return true, pl.dirEnsure(s)
	case StepSysctlSet:
		return true, pl.sysctl(s)
	case StepNginxTest, StepNginxReload:
		if pl.settingsChanged() {
			summary := "Check Nginx's configuration (nginx -t)"
			if s.Kind == StepNginxReload {
				summary = "Check Nginx's configuration, then reload Nginx so it uses it"
			}
			pl.change(Change{Kind: s.Kind, Unit: nginxUnit, Summary: summary})
		}
		return true, nil
	case StepCertbotCert, StepCertbotDelete:
		return true, pl.certbot(s)
	case StepHTTPCheck:
		return true, pl.httpCheck(s)
	case StepDNSCheck:
		return true, pl.dnsCheck(s)
	case StepNginxSite:
		return true, pl.site(s)
	case StepPanelDomain:
		return true, pl.panelDomain(s)
	case StepNginxSiteRemove:
		return true, pl.siteRemove(s)
	case StepNginxSiteRenew:
		return true, pl.siteRenew(s)
	case StepAppDeploy:
		return true, pl.app(s)
	case StepAppRemove:
		return true, pl.appRemove(s)
	case StepDockerSwitch:
		return true, pl.dockerSwitch()
	case StepPostgresInstall:
		return true, pl.postgresInstall(s)
	case StepDatabaseContainer:
		return true, pl.databaseContainer()
	case StepDatabaseContainerRemove:
		return true, pl.databaseContainerRemove()
	}
	return false, nil
}

func (pl *planner) symlink(s Step) error {
	target, exists, err := pl.probe.Readlink(pl.ctx, s.Path)
	if err != nil {
		return err
	}
	switch {
	case exists && target == s.Target:
		pl.unchanged(s.Path + " already points at " + s.Target)
	case exists:
		return &BlockedError{Reason: s.Path + " already exists and isn't a link to " + s.Target + ". Move it away first."}
	default:
		pl.change(Change{Kind: StepFileSymlink, Path: s.Path, Target: s.Target, Summary: "Link " + s.Path + " to " + s.Target})
	}
	return nil
}

func (pl *planner) fileRemove(s Step) error {
	content, mode, exists, err := pl.probe.ReadFile(pl.ctx, s.Path)
	if err != nil {
		return err
	}
	if !exists {
		pl.unchanged(s.Path + " is already gone")
		return nil
	}
	if !strings.Contains(firstLine(string(content)), "Managed by Panel (recipe ") {
		return &BlockedError{Reason: s.Path + " wasn't written by the panel, so it is left alone. Remove it yourself if you mean to."}
	}
	prev := string(content)
	pl.change(Change{Kind: StepFileRemove, Path: s.Path, Previous: &prev, Mode: modeString(mode), Summary: "Delete " + s.Path})
	return nil
}

func firstLine(s string) string {
	line, _, _ := strings.Cut(s, "\n")
	return line
}

func (pl *planner) dirEnsure(s Step) error {
	owner := "root"
	if s.User != "" {
		owner = pl.values[refName(s.User)].(string)
		if info, err := pl.probe.User(pl.ctx, owner); err != nil {
			return err
		} else if !info.Exists && !pl.createdHere(owner) {
			return InputErrors{{Field: refName(s.User), Message: "There is no user named " + owner}}
		}
	}
	info, err := pl.probe.DirInfo(pl.ctx, s.Path)
	if err != nil {
		return err
	}
	if !info.Exists {
		parent, err := pl.probe.DirExists(pl.ctx, path.Dir(s.Path))
		if err != nil {
			return err
		}
		if !parent {
			return &BlockedError{Reason: path.Dir(s.Path) + " doesn't exist. Install what makes it first (the web server makes /var/www)."}
		}
		pl.change(Change{Kind: StepDirEnsure, Path: s.Path, Mode: s.Mode, Owner: owner,
			Summary: fmt.Sprintf("Create the folder %s (%s, owned by %s)", s.Path, s.Mode, owner)})
		return nil
	}
	if modeString(info.Mode) == s.Mode && info.Owner == owner {
		pl.unchanged(s.Path + " exists with the right owner and mode")
		return nil
	}
	pl.change(Change{Kind: StepDirEnsure, Path: s.Path, Mode: s.Mode, Owner: owner, FromVersion: modeString(info.Mode) + " " + info.Owner,
		Summary: fmt.Sprintf("Set %s to %s, owned by %s (now %s, owned by %s)", s.Path, s.Mode, owner, modeString(info.Mode), info.Owner)})
	return nil
}

// sysctlFile keeps a recipe's kernel settings after a reboot.
func sysctlFile(recipeID string) string { return "/etc/sysctl.d/60-panel-" + recipeID + ".conf" }

func (pl *planner) sysctl(s Step) error {
	keys := make([]string, 0, len(s.Settings))
	for k := range s.Settings {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	want := map[string]string{}
	from := map[string]string{}
	var body strings.Builder
	for _, k := range keys {
		v := s.Settings[k]
		if name, isRef := placeholderOnly(v); isRef {
			v = strconv.Itoa(pl.values[name].(int))
		}
		fmt.Fprintf(&body, "%s = %s\n", k, v)
		current, _, exists, err := pl.probe.ReadFile(pl.ctx, "/proc/sys/"+strings.ReplaceAll(k, ".", "/"))
		if err != nil {
			return err
		}
		if !exists {
			return &BlockedError{Reason: "This kernel has no setting " + k + "."}
		}
		have := strings.Join(strings.Fields(string(current)), " ")
		if have != v {
			want[k] = v
			from[k] = have
		}
	}
	if err := planWrite(pl.ctx, pl.plan, Step{Kind: StepFileWrite, Path: sysctlFile(pl.recipe.ID), Mode: "0644"},
		FileContent(pl.recipe.ID, Step{}, body.String()), pl.probe); err != nil {
		return err
	}
	if len(want) == 0 {
		pl.unchanged("The kernel already uses these settings")
		return nil
	}
	parts := make([]string, 0, len(want))
	for _, k := range keys {
		if v, ok := want[k]; ok {
			parts = append(parts, k+" = "+v)
		}
	}
	pl.change(Change{Kind: StepSysctlSet, Settings: want, FromSettings: from, Summary: "Apply now: " + strings.Join(parts, ", ")})
	return nil
}

func (pl *planner) certbot(s Step) error {
	domain := pl.values[refName(s.Domain)].(string)
	_, exists, err := pl.probe.FileSHA256(pl.ctx, letsencryptLive+domain+"/cert.pem")
	if err != nil {
		return err
	}
	if s.Kind == StepCertbotDelete {
		if !exists {
			pl.unchanged("There is no certificate for " + domain)
			return nil
		}
		pl.change(Change{Kind: StepCertbotDelete, Domain: domain, Summary: "Delete the certificate for " + domain + " (this can't be undone)"})
		return nil
	}
	installed, err := pl.packages()
	if err != nil {
		return err
	}
	if !installed["certbot"] {
		return &BlockedError{Reason: "Certbot isn't installed. Apply Web server first."}
	}
	if exists {
		pl.unchanged("There is already a certificate for " + domain)
		return nil
	}
	staging := s.Staging != "" && pl.values[refName(s.Staging)].(bool)
	summary := "Get a certificate for " + domain + " from Let's Encrypt (checked over HTTP in " + s.Webroot + ")"
	if staging {
		summary = "Get a test certificate for " + domain + " from Let's Encrypt's staging service (browsers don't trust it)"
	}
	pl.change(Change{Kind: StepCertbotCert, Domain: domain, Path: s.Webroot, Staging: staging, Summary: summary})
	return nil
}

func (pl *planner) httpCheck(s Step) error {
	if !pl.settingsChanged() {
		return nil
	}
	url, err := Render(s.URL, pl.values)
	if err != nil {
		return err
	}
	pl.change(Change{Kind: StepHTTPCheck, URL: url, Expect: s.Expect,
		Summary: fmt.Sprintf("Check that %s answers %d; if not, undo everything above", url, s.Expect)})
	return nil
}

func (pl *planner) dnsCheck(s Step) error {
	return pl.checkDNS(pl.values[refName(s.Domain)].(string))
}

// checkDNS blocks the plan unless domain points at this server.
func (pl *planner) checkDNS(domain string) error {
	found, err := pl.probe.LookupHost(pl.ctx, domain)
	if err != nil {
		return err
	}
	mine, err := pl.probe.PublicAddresses(pl.ctx)
	if err != nil {
		return err
	}
	here := "this server's address"
	if len(mine) > 0 {
		here = strings.Join(mine, " or ")
	}
	if len(found) == 0 {
		return &BlockedError{Reason: domain + " has no DNS record yet. At your domain registrar (or DNS host), add an A record for " +
			domain + " pointing to " + here + ", wait a few minutes, then plan again."}
	}
	if len(mine) == 0 {
		pl.unchanged(domain + " resolves to " + strings.Join(found, ", ") + "; this server has no public address of its own to compare (it is behind NAT)")
		return nil
	}
	if slices.ContainsFunc(found, func(a string) bool { return slices.Contains(mine, a) }) {
		pl.unchanged(domain + " points at this server")
		return nil
	}
	return &BlockedError{Reason: domain + " points at " + strings.Join(found, ", ") + ", not at this server (" + here +
		"). Change its A record at your registrar, wait a few minutes, then plan again."}
}

// PublicOnly keeps the addresses reachable from the internet.
func PublicOnly(addrs []string) []string {
	var out []string
	for _, a := range addrs {
		ip, err := netip.ParseAddr(a)
		if err != nil || ip.IsPrivate() || ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsUnspecified() ||
			netip.MustParsePrefix("100.64.0.0/10").Contains(ip) {
			continue
		}
		out = append(out, ip.Unmap().String())
	}
	return out
}

// The undo kinds of these steps.
const (
	undoSymlinkRemove = "symlink.remove"
	undoDirRemove     = "dir.remove"
	undoDirReset      = "dir.reset"
	undoSysctlRestore = "sysctl.restore"
	undoCertDelete    = "certbot.delete"
	undoSymlinkCreate = "symlink.create"
)

// applyMore applies the kinds stepMore plans.
func (a *Applier) applyMore(ctx context.Context, c Change, out io.Writer) (Undo, bool, error) {
	switch c.Kind {
	case StepFileSymlink:
		undo := Undo{Kind: undoSymlinkRemove, Path: c.Path, Summary: "Remove the link " + c.Path}
		return undo, true, a.Exec.Symlink(c.Target, c.Path)
	case StepFileRemove:
		mode, err := parseMode(c.Mode)
		if err != nil || c.Previous == nil {
			return Undo{}, true, fmt.Errorf("can't remove %s: nothing saved to restore", c.Path)
		}
		backup, err := a.Exec.Backup(c.Path, []byte(*c.Previous), mode)
		if err != nil {
			return Undo{}, true, err
		}
		undo := Undo{Kind: undoFileRestore, Path: c.Path, Backup: backup, Previous: c.Previous, Mode: mode, Summary: "Put " + c.Path + " back"}
		return undo, true, a.Exec.RemoveFile(c.Path)
	case StepDirEnsure:
		mode, err := parseMode(c.Mode)
		if err != nil {
			return Undo{}, true, err
		}
		owner := c.Owner
		if owner == "root" {
			owner = ""
		}
		if c.FromVersion == "" {
			undo := Undo{Kind: undoDirRemove, Path: c.Path, Summary: "Remove " + c.Path + " if it is still empty"}
			return undo, true, a.Exec.MakeDir(c.Path, mode, owner)
		}
		fromMode, fromOwner, _ := strings.Cut(c.FromVersion, " ")
		prev, _ := parseMode(fromMode)
		undo := Undo{Kind: undoDirReset, Path: c.Path, Mode: prev, User: fromOwner, Summary: "Set " + c.Path + " back to " + c.FromVersion}
		if err := a.Exec.Chmod(c.Path, mode); err != nil {
			return undo, true, err
		}
		return undo, true, a.Exec.Chown(c.Path, c.Owner)
	case StepSysctlSet:
		undo := Undo{Kind: undoSysctlRestore, Settings: c.FromSettings, Summary: "Put the previous kernel settings back"}
		return undo, true, a.sysctlWrite(ctx, c.Settings, out)
	case StepNginxTest:
		return Undo{Kind: undoNone, Summary: "A check changes nothing"}, true, a.Exec.Run(ctx, []string{nginxBin, "-t"}, out)
	case StepNginxReload:
		undo := Undo{Kind: undoServiceReload, Unit: nginxUnit, Summary: "Reload Nginx with the restored settings"}
		return undo, true, a.reload(ctx, undo, out)
	case StepFileUnlink:
		undo := Undo{Kind: undoSymlinkCreate, Path: c.Path, Target: c.Target, Summary: "Put the link " + c.Path + " back"}
		target, exists, err := a.Probe.Readlink(ctx, c.Path)
		if err != nil {
			return undo, true, err
		}
		if exists && target == "" {
			return undo, true, fmt.Errorf("%s isn't a link, so it is left alone", c.Path)
		}
		return undo, true, a.Exec.RemoveFile(c.Path)
	case StepCertbotCert:
		undo := Undo{Kind: undoCertDelete, Path: c.Domain, Summary: "Delete the certificate for " + c.Domain}
		if c.Expand {
			undo = Undo{Kind: undoNone, Summary: "The certificate keeps the added names: the ones it had still need it"}
		}
		return undo, true, a.certbotCert(ctx, c, out)
	case StepCertbotInstall:
		undo, err := a.certbotInstall(ctx, c, out)
		return undo, true, err
	case StepCertbotDelete:
		undo := Undo{Kind: undoNone, Summary: "A deleted certificate can't be restored; get a new one"}
		return undo, true, a.Exec.Run(ctx, []string{certbotBin, "delete", "--cert-name", c.Domain, "--non-interactive"}, out)
	case StepSiteAuth:
		// Hashed now, with a fresh salt, so the plan (and its hash) never
		// depends on the salt and never holds the password.
		hash, err := HashPasswordSHA512Crypt(c.Secret)
		if err != nil {
			return Undo{}, true, err
		}
		c.Content = c.User + ":" + hash + "\n"
		undo, err := a.writeFile(ctx, c, c.Owner, out)
		return undo, true, err
	case StepDockerSwitch:
		undo, err := a.applyDockerSwitch(ctx, c, out)
		return undo, true, err
	case StepDatabaseContainer:
		undo, err := a.applyDatabaseContainer(ctx, c, out)
		return undo, true, err
	case StepDatabaseContainerRemove:
		undo, err := a.applyDatabaseContainerRemove(ctx, c, out)
		return undo, true, err
	case StepCertbotRenew:
		undo := Undo{Kind: undoNone, Summary: "A renewed certificate stays: the one it replaced is no longer kept"}
		return undo, true, a.Exec.Run(ctx, []string{certbotBin, "renew", "--cert-name", c.Domain, "--force-renewal", "--non-interactive"}, out)
	case StepHTTPCheck:
		undo := Undo{Kind: undoNone, Summary: "A check changes nothing"}
		status, err := a.httpSettled(ctx, c)
		if err != nil {
			return undo, true, fmt.Errorf("%s didn't answer: %w", c.URL, err)
		}
		_, _ = fmt.Fprintf(out, "%s answered %d\n", c.URL, status)
		if c.Expect == 0 && isGatewayError(status) {
			return undo, true, fmt.Errorf("%s answered %d: Nginx works, but the app behind it isn't answering. "+
				"Check that it is running and listening on the port the site points to", c.URL, status)
		}
		if c.Expect != 0 && status != c.Expect {
			return undo, true, fmt.Errorf("%s answered %d, expected %d", c.URL, status, c.Expect)
		}
		return undo, true, nil
	}
	return Undo{}, false, nil
}

// reloadSettle is how long http.check keeps trying to connect. A reload
// only signals Nginx, which opens new ports (443 after a certificate) a
// moment later, so the first try can find nothing listening yet.
var reloadSettle = 10 * time.Second

// httpSettled asks again while the connection fails, up to reloadSettle.
// Any HTTP answer ends it: a wrong status isn't something waiting fixes.
func (a *Applier) httpSettled(ctx context.Context, c Change) (int, error) {
	deadline := time.Now().Add(reloadSettle)
	for {
		status, err := a.Exec.HTTPStatus(ctx, c.URL, c.ConnectTo, c.Insecure)
		if err == nil || time.Now().After(deadline) {
			return status, err
		}
		select {
		case <-ctx.Done():
			return 0, ctx.Err()
		case <-time.After(time.Second):
		}
	}
}

// isGatewayError is Nginx's answer when the upstream doesn't: refused
// (502), down (503) or too slow (504).
func isGatewayError(status int) bool { return status == 502 || status == 503 || status == 504 }

// certbotCert gets or expands a certificate through the shared challenge
// folder. A real one is tried against Let's Encrypt's staging service
// first (--dry-run saves nothing): a mistake then costs nothing, instead
// of counting towards the real service's rate limits.
func (a *Applier) certbotCert(ctx context.Context, c Change, out io.Writer) error {
	domains := c.Domains
	if len(domains) == 0 {
		domains = []string{c.Domain}
	}
	// A site's certificate comes through certbot's nginx plugin, which
	// answers the challenge from a temporary server block and leaves the
	// vhost alone (certbot.install edits it after). A webroot is only for
	// a recipe that names its folder.
	argv := []string{certbotBin, "certonly", "--nginx"}
	if c.Path != "" {
		argv = []string{certbotBin, "certonly", "--webroot", "--webroot-path", c.Path}
	}
	argv = append(argv, "--cert-name", c.Domain, "--non-interactive", "--agree-tos", "--register-unsafely-without-email")
	for _, d := range domains {
		argv = append(argv, "--domain", d)
	}
	if c.Expand {
		argv = append(argv, "--expand")
	}
	if c.Staging {
		return a.Exec.Run(ctx, append(argv, "--test-cert"), out)
	}
	_, _ = fmt.Fprintln(out, "Trying it against Let's Encrypt's staging service first:")
	if err := a.Exec.Run(ctx, append(slices.Clone(argv), "--dry-run"), out); err != nil {
		return fmt.Errorf("the test run failed, so no real certificate was requested: %w", err)
	}
	return a.Exec.Run(ctx, argv, out)
}

// certbotInstall has certbot's nginx plugin add the certificate's lines
// and the http:// redirect to the vhost. certbot edits the file itself, so
// its content is saved first: undo writes it back.
func (a *Applier) certbotInstall(ctx context.Context, c Change, out io.Writer) (Undo, error) {
	current, mode, exists, err := a.Probe.ReadFile(ctx, c.Path)
	if err != nil {
		return Undo{}, err
	}
	if !exists {
		return Undo{}, fmt.Errorf("%s isn't there for certbot to add HTTPS to", c.Path)
	}
	backup, err := a.Exec.Backup(c.Path, current, mode)
	if err != nil {
		return Undo{}, fmt.Errorf("back up %s: %w", c.Path, err)
	}
	prev := string(current)
	undo := Undo{Kind: undoFileRestore, Path: c.Path, Backup: backup, Previous: &prev, Mode: mode,
		Summary: "Put " + c.Path + " back as it was before certbot"}
	argv := []string{certbotBin, "install", "--nginx", "--cert-name", c.Domain, "--redirect", "--non-interactive"}
	return undo, a.Exec.Run(ctx, argv, out)
}

func (a *Applier) sysctlWrite(ctx context.Context, settings map[string]string, out io.Writer) error {
	keys := make([]string, 0, len(settings))
	for k := range settings {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		if !sysctlKeyPattern.MatchString(k) || !sysctlValuePattern.MatchString(settings[k]) {
			return fmt.Errorf("bad kernel setting %s = %q", k, settings[k])
		}
		if err := a.Exec.Run(ctx, []string{sysctlBin, "-w", k + "=" + settings[k]}, out); err != nil {
			return err
		}
	}
	return nil
}

// revertMore runs the undos of applyMore.
func (a *Applier) revertMore(ctx context.Context, u Undo, out io.Writer) (bool, error) {
	switch u.Kind {
	case undoSymlinkRemove:
		return true, a.Exec.RemoveFile(u.Path)
	case undoDirRemove:
		err := a.Exec.RemoveFile(u.Path)
		if errors.Is(err, syscall.ENOTEMPTY) || errors.Is(err, syscall.EEXIST) {
			_, _ = fmt.Fprintf(out, "Left %s in place: it has files in it now\n", u.Path)
			return true, nil
		}
		return true, err
	case undoDirReset:
		if err := a.Exec.Chmod(u.Path, u.Mode); err != nil {
			return true, err
		}
		return true, a.Exec.Chown(u.Path, u.User)
	case undoSysctlRestore:
		return true, a.sysctlWrite(ctx, u.Settings, out)
	case undoContainerDown:
		return true, a.revertDatabaseContainer(ctx, u, out)
	case undoSymlinkCreate:
		return true, a.Exec.Symlink(u.Target, u.Path)
	case undoCertDelete:
		_, exists, err := a.Probe.FileSHA256(ctx, letsencryptLive+u.Path+"/cert.pem")
		if err != nil || !exists {
			return true, err
		}
		return true, a.Exec.Run(ctx, []string{certbotBin, "delete", "--cert-name", u.Path, "--non-interactive"}, out)
	}
	return false, nil
}

// DirInfo is a folder's state for dir.ensure.
type DirInfo struct {
	Exists bool
	Mode   fs.FileMode
	Owner  string
}
