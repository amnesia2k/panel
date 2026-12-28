package recipes

import (
	"context"
	"crypto/x509"
	"encoding/pem"
	"fmt"
	"path"
	"reflect"
	"slices"
	"strings"
	"time"
)

// The site recipes' inputs, read by name: nginx.site takes the whole form.
var siteInputTypes = map[string]InputType{
	"domain": InputHostname, "www": InputBool, "upstream": InputChoice, "port": InputPort,
	"address": InputAddress, "https": InputBool, "websocket": InputBool, "max_upload": InputInteger,
	"enabled": InputBool, "staging": InputBool, "compress": InputBool, "aliases": InputHostnames,
	"auth_user": InputLogin, "auth_password": InputPassword, "replace_existing": InputBool,
	"file_name": InputFileName, "custom_config": InputNginxConfig,
}

// siteRenewInputTypes are site-renew's inputs.
var siteRenewInputTypes = map[string]InputType{"domain": InputHostname}

// siteRemoveInputTypes are site-remove's inputs.
var siteRemoveInputTypes = map[string]InputType{"domain": InputHostname, "delete_cert": InputBool}

// checkInputSet checks a recipe declares exactly these inputs, so a step
// that reads them by name can't find a missing or mistyped one.
func checkInputSet(inputs map[string]*Input, want map[string]InputType) error {
	for name, t := range want {
		in, ok := inputs[name]
		if !ok || in.Type != t {
			return fmt.Errorf("the recipe needs a %s input named %q", t, name)
		}
	}
	if len(inputs) != len(want) {
		return fmt.Errorf("the recipe may only have the inputs %v", slices.Sorted(mapsKeys(want)))
	}
	if up, ok := inputs["upstream"]; ok {
		for _, o := range up.Options {
			if o != UpstreamPort && o != UpstreamAddress && o != UpstreamFolder {
				return fmt.Errorf("upstream: %q isn't a kind of site", o)
			}
		}
	}
	return nil
}

func mapsKeys[V any](m map[string]V) func(func(string) bool) {
	return func(yield func(string) bool) {
		for k := range m {
			if !yield(k) {
				return
			}
		}
	}
}

// siteSettings reads the form of a site recipe. The hand-edited
// configuration, if any, is apart: it isn't a setting the vhost records.
func (pl *planner) siteSettings() (SiteSettings, error) {
	v := pl.values
	s := SiteSettings{
		Domain: v["domain"].(string), WWW: v["www"].(bool), Upstream: v["upstream"].(string),
		HTTPS: v["https"].(bool), WebSocket: v["websocket"].(bool), MaxUploadMB: v["max_upload"].(int),
		Enabled: v["enabled"].(bool), Staging: v["staging"].(bool), Compress: v["compress"].(bool),
		Aliases: strings.Fields(v["aliases"].(string)), AuthUser: v["auth_user"].(string),
		File: v["file_name"].(string),
	}
	if s.File == "" {
		s.File = defaultSiteFile(s.Domain)
	}
	var errs InputErrors
	if !strings.Contains(s.Domain, ".") || strings.ToLower(s.Domain) != s.Domain || strings.HasPrefix(s.Domain, "www.") {
		errs = append(errs, FieldError{"domain", "must be a lower-case domain like app.example.com, without www. (tick the www box for that)"})
	}
	switch s.Upstream {
	case UpstreamPort:
		s.Port = v["port"].(int)
		if s.Port == pl.probe.PanelPort() {
			errs = append(errs, FieldError{"port", "That is the panel's own port"})
		}
	case UpstreamAddress:
		s.Address = v["address"].(string)
		if s.Address == "" {
			errs = append(errs, FieldError{"address", "is required for a site on another server"})
		}
	}
	for _, a := range s.Aliases {
		if a == s.Domain || a == "www."+s.Domain {
			errs = append(errs, FieldError{"aliases", a + " is already the site's domain (or its www)"})
		}
	}
	if s.Staging && !s.HTTPS {
		errs = append(errs, FieldError{"staging", "is only for HTTPS sites"})
	}
	if len(errs) > 0 {
		return s, errs
	}
	return s, nil
}

// siteLayout is where a site's vhost lives: Debian's sites-available with
// a link in sites-enabled, or nginx.org's conf.d.
type siteLayout struct {
	file string
	link string // "" in conf.d
}

// site plans a whole site: the challenge folder, the vhost (HTTP first when
// a certificate is still needed), the certificate, the final vhost, and a
// check over the real address.
func (pl *planner) site(Step) error {
	s, err := pl.siteSettings()
	if err != nil {
		return err
	}
	custom, _ := pl.values["custom_config"].(string)
	return pl.planSite(s, custom)
}

// planSite plans a site from its settings, whichever form they came from
// (the site recipe, or Settings › Panel address). custom, when set, is the
// server configuration the person wrote, used as the final vhost instead
// of the one built from the form.
func (pl *planner) planSite(s SiteSettings, custom string) error {
	installed, err := pl.packages()
	if err != nil {
		return err
	}
	if !installed["nginx"] {
		return &BlockedError{Reason: "Nginx isn't installed. Apply Web server first: it installs Nginx and Certbot."}
	}
	if s.HTTPS && !installed["certbot"] {
		return &BlockedError{Reason: "Certbot isn't installed. Apply Web server first: it installs Nginx and Certbot."}
	}
	layout, existing, err := pl.siteFileFor(s.Domain, s.File)
	if err != nil {
		return err
	}
	if existing {
		// A site keeps its file: renaming it would leave the old link and
		// the old name in every guide the person followed.
		s.File = siteFileName(s, layout)
	}
	s.Custom = custom != ""
	if !s.Enabled && layout.link == "" {
		return InputErrors{{Field: "enabled", Message: "Turning a site off needs Debian's sites-enabled layout; this Nginx uses conf.d"}}
	}
	if err := pl.siteOwnership(s, layout); err != nil {
		return err
	}
	if s.Enabled {
		if err := pl.sitePorts(s); err != nil {
			return err
		}
	}
	if s.HTTPS && s.Enabled {
		for _, name := range s.Names() {
			if err := pl.checkDNS(name); err != nil {
				return err
			}
		}
	}

	if s.Upstream == UpstreamFolder {
		if err := pl.siteFolder(s); err != nil {
			return err
		}
	}
	if err := pl.siteAuth(s, layout); err != nil {
		return err
	}

	cert, err := pl.certificate(s.Domain)
	if err != nil {
		return err
	}
	webroot, err := pl.renewsByWebroot(s.Domain)
	if err != nil {
		return err
	}
	current, _, exists, err := pl.probe.ReadFile(pl.ctx, layout.file)
	if err != nil {
		return err
	}
	content, err := pl.siteContent(s, custom, string(current), exists, webroot)
	if err != nil {
		return err
	}
	needCert := s.HTTPS && s.Enabled && !cert.covers(s.Names())
	// The panel's own site is written with its HTTPS lines in; any other
	// site gets them from certbot, unless the file already has them.
	needInstall := s.HTTPS && s.Enabled && s.Upstream != UpstreamPanel && !HasCertificate(content, s.Domain)
	before := len(pl.plan.Changes)

	// The certificate comes first, while the vhost on disk is still the
	// old one: certbot's nginx plugin reloads Nginx, and a live HTTPS site
	// must keep its HTTPS lines until certbot puts them in the new file.
	// With no server block for the name yet, certbot answers the challenge
	// from a temporary one of its own.
	if needCert {
		pl.planCert(s, cert)
	}
	written := len(pl.plan.Changes)
	if err := planWrite(pl.ctx, pl.plan, Step{Kind: StepFileWrite, Path: layout.file, Mode: "0644"}, content, pl.probe); err != nil {
		return err
	}
	if s.Custom && len(pl.plan.Changes) > written {
		pl.plan.Changes[written].Summary = "Write your configuration to " + layout.file
	}
	if err := pl.siteLink(layout, s.Enabled); err != nil {
		return err
	}
	if needInstall {
		// No reload before this: certbot checks and reloads Nginx itself
		// once its lines are in, so the site never runs without them.
		pl.change(Change{Kind: StepCertbotInstall, Domain: s.Domain, Path: layout.file,
			Summary: "Let certbot add HTTPS to " + layout.file + ": the certificate's lines, and a redirect from http:// (as `certbot --nginx` does)"})
	}
	if len(pl.plan.Changes) == before {
		return nil
	}
	if s.HTTPS {
		if err := pl.renewHook(); err != nil {
			return err
		}
	}
	pl.nginxApply()
	if s.Enabled {
		pl.siteCheck(s)
	}
	return nil
}

// siteContent is the vhost the plan ends with: the person's text, or the
// form's, header first. A site certbot has since added HTTPS to is kept as
// it is while the panel would write the same server blocks again (the same
// Source): rewriting it would only take certbot's lines out to put them
// back. The same text pasted back (certbot's lines included) is kept too.
func (pl *planner) siteContent(s SiteSettings, custom, current string, exists bool, webroot bool) (string, error) {
	var content string
	var err error
	if s.Custom {
		body := CustomBody(custom)
		for _, w := range customWarnings(s, body, webroot) {
			pl.warn(w)
		}
		content, err = RenderCustomVhost(pl.recipe.ID, s, body)
	} else {
		content, err = RenderVhost(pl.recipe.ID, s, webroot)
	}
	if err != nil || !exists || s.Upstream == UpstreamPanel {
		return content, err
	}
	if HasCertificate(current, s.Domain) && metaLine(current) == metaLine(content) {
		return current, nil
	}
	if CustomBody(current) == CustomBody(content) && sameSettings(current, content) {
		return current, nil
	}
	return content, nil
}

// sameSettings is whether two vhosts record the same form, Source aside.
func sameSettings(a, b string) bool {
	sa, okA := ParseSiteMeta(a)
	sb, okB := ParseSiteMeta(b)
	sa.Source, sb.Source = "", ""
	return okA && okB && reflect.DeepEqual(sa, sb)
}

// metaLine is a vhost's settings line, or "" without one.
func metaLine(content string) string {
	for _, line := range strings.SplitN(content, "\n", 4) {
		if strings.HasPrefix(line, siteMetaPrefix) {
			return line
		}
	}
	return ""
}

// renewsByWebroot is whether certbot renews the domain's certificate
// through the old challenge folder (it was got before the panel used the
// nginx plugin): its vhost must keep serving that folder.
func (pl *planner) renewsByWebroot(domain string) (bool, error) {
	conf, _, exists, err := pl.probe.ReadFile(pl.ctx, letsencryptRenewal+domain+".conf")
	if err != nil || !exists {
		return false, err
	}
	for _, line := range strings.Split(string(conf), "\n") {
		key, value, ok := strings.Cut(line, "=")
		if ok && strings.TrimSpace(key) == "authenticator" {
			return strings.TrimSpace(value) == "webroot", nil
		}
	}
	return false, nil
}

// siteOwnership refuses to take over a domain another config already
// serves: two server blocks for one name, and Nginx silently picks one.
func (pl *planner) siteOwnership(s SiteSettings, layout siteLayout) error {
	content, _, exists, err := pl.probe.ReadFile(pl.ctx, layout.file)
	if err != nil {
		return err
	}
	replace := pl.values["replace_existing"] == true
	if exists {
		meta, ok := ParseSiteMeta(string(content))
		if ok && meta.Domain != s.Domain {
			return pl.fileNameError(layout.file + " is already the panel's site for " + meta.Domain + ". Choose another file name.")
		}
		if !ok {
			if !replace {
				return pl.fileNameError(layout.file + " already exists and wasn't made by the panel, so it is left alone. " +
					"Choose another file name, or take that site over from Sites (Take over), which shows the old file and lets undo put it back.")
			}
			if err := adoptable(s, layout.file, string(content)); err != nil {
				return err
			}
		}
	}
	for _, dir := range []string{sitesEnabled, nginxConfD} {
		files, err := pl.probe.ListDir(pl.ctx, dir)
		if err != nil {
			return err
		}
		for _, f := range files {
			full := dir + f
			if full == layout.file || full == layout.link || full == siteMapsFile {
				continue
			}
			other, ok := pl.readConf(dir, full)
			if !ok {
				continue
			}
			if _, managed := ParseSiteMeta(string(other)); managed {
				continue
			}
			for _, name := range s.Names() {
				if !slices.Contains(ServerNames(other), name) {
					continue
				}
				if !replace {
					return &BlockedError{Reason: fmt.Sprintf("%s is already served by %s, which the panel didn't make. "+
						"The panel won't add a second configuration for it: Nginx would pick one of the two and ignore the other. "+
						"Tick \"Replace the existing configuration\" to take it over.", name, full)}
				}
				if err := adoptable(s, full, other); err != nil {
					return err
				}
				if err := pl.retire(dir, full); err != nil {
					return err
				}
				break
			}
		}
	}
	return nil
}

// fileNameError points at the file name field on the site form; Panel
// address has none, so there it is a reason the plan can't run.
func (pl *planner) fileNameError(msg string) error {
	if _, ok := pl.values["file_name"]; ok {
		return InputErrors{{Field: "file_name", Message: msg}}
	}
	return &BlockedError{Reason: msg}
}

// webPorts are the ports Nginx must answer on for a site.
var webPorts = []int{80, 443}

// sitePorts refuses when another program holds port 80 or 443 (Nginx
// couldn't answer there), and warns when nothing listens on the app's
// port: the check at the end would get 502 and undo the site.
func (pl *planner) sitePorts(s SiteSettings) error {
	ports, err := pl.probe.Listening(pl.ctx)
	if err != nil {
		return err
	}
	for _, p := range ports {
		// An unknown program can't be told apart from Nginx: let nginx -t and the check decide.
		if slices.Contains(webPorts, p.Port) && p.Program != "" && p.Program != "nginx" {
			return &BlockedError{Reason: fmt.Sprintf("%s already listens on port %d, so Nginx can't answer there. "+
				"If %s serves other sites, keep it and set this domain up there instead; the panel won't stop it for you.",
				p.Program, p.Port, p.Program)}
		}
	}
	if s.Upstream == UpstreamPort && !slices.ContainsFunc(ports, func(p ListeningPort) bool { return p.Port == s.Port }) {
		pl.warn(fmt.Sprintf("Nothing listens on port %d yet. Start the app first: until it runs, visitors get "+
			"\"502 Bad Gateway\", and the check at the end of this job fails and undoes the site.", s.Port))
	}
	return nil
}

// adoptable refuses to replace a configuration that also serves names this
// site doesn't: taking it away would take those sites down too.
func adoptable(s SiteSettings, file, conf string) error {
	for _, n := range ServerNames(conf) {
		if n != "_" && !slices.Contains(s.Names(), n) {
			return &BlockedError{Reason: fmt.Sprintf("%s also serves %s, so replacing it would take that down too. "+
				"Split it into one file per domain first, or add %s to this site's extra domains.", file, n, n)}
		}
	}
	return nil
}

// retire turns off an existing configuration the site replaces: a link in
// sites-enabled is removed (its file stays in sites-available); a file is
// removed with its content kept, so undo puts it back.
func (pl *planner) retire(dir, full string) error {
	target, isLink, err := pl.probe.Readlink(pl.ctx, full)
	if err != nil {
		return err
	}
	if isLink && dir == sitesEnabled {
		pl.change(Change{Kind: StepFileUnlink, Path: full, Target: target,
			Summary: "Turn off the old configuration " + full + " (its file " + target + " is kept)"})
		return nil
	}
	content, mode, exists, err := pl.probe.ReadFile(pl.ctx, full)
	if err != nil || !exists {
		return err
	}
	prev := string(content)
	pl.change(Change{Kind: StepFileRemove, Path: full, Previous: &prev, Mode: modeString(mode),
		Summary: "Remove the old configuration " + full + " (kept in the job's backup; undo puts it back)"})
	return nil
}

// nginxWorker is the account Nginx's workers run as, which must read a
// site's password file: Debian's packages use www-data, nginx.org's nginx.
func nginxWorker(layout siteLayout) string {
	if layout.link == "" {
		return "nginx"
	}
	return "www-data"
}

// siteAuth plans a protected site's password file, before the vhost that
// names it (nginx -t fails on a missing file), or its removal when the
// site is no longer protected.
func (pl *planner) siteAuth(s SiteSettings, layout siteLayout) error {
	file := s.AuthFile()
	current, mode, exists, err := pl.probe.ReadFile(pl.ctx, file)
	if err != nil {
		return err
	}
	if s.AuthUser == "" {
		if exists {
			prev := string(current)
			pl.change(Change{Kind: StepFileRemove, Path: file, Previous: &prev, Mode: modeString(mode),
				Summary: "Remove the site's login (" + file + ")"})
		}
		return nil
	}
	password, _ := pl.values["auth_password"].(string)
	user, hash, _ := strings.Cut(strings.TrimSpace(string(current)), ":")
	sameUser := exists && user == s.AuthUser
	if password == "" {
		if sameUser {
			pl.unchanged("The login " + s.AuthUser + " keeps its password")
			return nil
		}
		return InputErrors{{Field: "auth_password", Message: "is needed to protect the site with the login " + s.AuthUser}}
	}
	if sameUser && passwordMatches(hash, password) {
		pl.unchanged("The login " + s.AuthUser + " already has this password")
		return nil
	}
	if err := pl.ensureDir(siteAuthDir, "0755"); err != nil {
		return err
	}
	pl.change(Change{Kind: StepSiteAuth, Path: file, Mode: "0440", User: s.AuthUser, Owner: nginxWorker(layout), Secret: password,
		Summary: "Set the password for the login " + s.AuthUser + " (" + file + ", readable by Nginx only)"})
	return nil
}

// passwordMatches checks a password against a "$6$salt$..." hash.
func passwordMatches(hash, password string) bool {
	parts := strings.Split(hash, "$")
	if len(parts) != 4 || parts[1] != "6" {
		return false
	}
	got, err := sha512Crypt(password, parts[2])
	return err == nil && got == hash
}

// siteRenew plans renewing a managed HTTPS site's certificate now.
func (pl *planner) siteRenew(Step) error {
	domain := pl.values["domain"].(string)
	layout, _, err := pl.siteFileFor(domain, "")
	if err != nil {
		return err
	}
	content, _, exists, err := pl.probe.ReadFile(pl.ctx, layout.file)
	if err != nil {
		return err
	}
	meta, managed := ParseSiteMeta(string(content))
	if !exists || !managed || meta.Domain != domain {
		return &BlockedError{Reason: "The panel has no site for " + domain + "."}
	}
	if !meta.HTTPS {
		return &BlockedError{Reason: domain + " doesn't use HTTPS, so it has no certificate to renew. Edit the site to turn HTTPS on."}
	}
	cert, err := pl.certificate(domain)
	if err != nil {
		return err
	}
	if !cert.Exists {
		return &BlockedError{Reason: domain + " has no certificate yet. Edit the site and apply it again to get one."}
	}
	pl.change(Change{Kind: StepCertbotRenew, Domain: domain,
		Summary: fmt.Sprintf("Renew the certificate for %s now (it expires on %s); Nginx reloads to use the new one",
			domain, cert.NotAfter.UTC().Format("2 January 2006"))})
	return nil
}

// readConf reads one Nginx config file, following the link that every
// entry of sites-enabled is. A file it can't read can't be checked, and is
// skipped: nginx -t still runs before any reload.
func (pl *planner) readConf(dir, full string) (string, bool) {
	return readConf(pl.ctx, pl.probe, dir, full)
}

func readConf(ctx context.Context, probe Prober, dir, full string) (string, bool) {
	target, isLink, err := probe.Readlink(ctx, full)
	if err != nil {
		return "", false
	}
	if isLink && target != "" {
		if !path.IsAbs(target) {
			target = path.Join(dir, target)
		}
		full = target
	}
	content, _, ok, err := probe.ReadFile(ctx, full)
	if err != nil || !ok {
		return "", false
	}
	return string(content), true
}

// ServerNames lists the names in a config's server_name lines.
func ServerNames(conf string) []string {
	var names []string
	for _, line := range strings.Split(conf, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "#") {
			continue
		}
		rest, ok := strings.CutPrefix(line, "server_name")
		if !ok || (rest != "" && rest[0] != ' ' && rest[0] != '\t') {
			continue
		}
		rest, _, _ = strings.Cut(rest, ";")
		names = append(names, strings.Fields(rest)...)
	}
	return names
}

// siteFolder creates a static site's folder and a first page, never
// replacing a page that is already there.
func (pl *planner) siteFolder(s SiteSettings) error {
	if err := pl.ensureDir(s.Root(), "0755"); err != nil {
		return err
	}
	index := s.Root() + "/index.html"
	_, _, exists, err := pl.probe.ReadFile(pl.ctx, index)
	if err != nil || exists {
		return err
	}
	page := fmt.Sprintf("<!doctype html>\n<title>%s</title>\n<p>%s is set up. Replace this page with your site's files in %s.</p>\n",
		s.Domain, s.Domain, s.Root())
	pl.change(Change{Kind: StepFileWrite, Path: index, Content: page, Mode: "0644", Summary: "Create a first page, " + index})
	return nil
}

// ensureDir plans a folder owned by root, unless it exists.
func (pl *planner) ensureDir(dir, mode string) error {
	info, err := pl.probe.DirInfo(pl.ctx, dir)
	if err != nil {
		return err
	}
	if info.Exists {
		return nil
	}
	pl.change(Change{Kind: StepDirEnsure, Path: dir, Mode: mode, Owner: "root", Summary: "Create the folder " + dir})
	return nil
}

// siteLink puts the sites-enabled link in place, or takes it away.
func (pl *planner) siteLink(layout siteLayout, enabled bool) error {
	if layout.link == "" {
		return nil
	}
	target, exists, err := pl.probe.Readlink(pl.ctx, layout.link)
	if err != nil {
		return err
	}
	planned := slices.ContainsFunc(pl.plan.Changes, func(c Change) bool { return c.Kind == StepFileSymlink && c.Path == layout.link })
	switch {
	case enabled && planned:
	case enabled && !exists:
		pl.change(Change{Kind: StepFileSymlink, Path: layout.link, Target: layout.file, Summary: "Turn the site on: link " + layout.link})
	case enabled && target != layout.file:
		return &BlockedError{Reason: layout.link + " exists but doesn't point at " + layout.file + ". Remove it yourself, then plan again."}
	case !enabled && exists:
		pl.change(Change{Kind: StepFileUnlink, Path: layout.link, Target: layout.file, Summary: "Turn the site off: remove the link " + layout.link})
	}
	return nil
}

// nginxApply checks the configuration, then reloads Nginx.
func (pl *planner) nginxApply() {
	pl.change(Change{Kind: StepNginxTest, Summary: "Check the Nginx configuration (nginx -t)"})
	pl.change(Change{Kind: StepNginxReload, Unit: nginxUnit, Summary: "Reload Nginx"})
}

// Certificate is what is known of a certificate certbot keeps.
type Certificate struct {
	Exists   bool
	Names    []string
	NotAfter time.Time
}

func (c Certificate) covers(names []string) bool {
	return c.Exists && !slices.ContainsFunc(names, func(n string) bool { return !slices.Contains(c.Names, n) })
}

func (pl *planner) certificate(domain string) (Certificate, error) {
	return ReadCertificate(pl.ctx, pl.probe, domain)
}

// letsencryptArchive is where certbot keeps every certificate it got; the
// live folder only links to the newest one there.
const letsencryptArchive = "/etc/letsencrypt/archive/"

// ReadCertificate reads the certificate certbot keeps under domain's name.
// live/<domain>/cert.pem is a link into archive/, and the prober never
// follows links, so the link is resolved here and must stay in archive/.
func ReadCertificate(ctx context.Context, probe Prober, domain string) (Certificate, error) {
	file := letsencryptLive + domain + "/cert.pem"
	target, _, err := probe.Readlink(ctx, file)
	if err != nil {
		return Certificate{}, err
	}
	if target != "" {
		if !path.IsAbs(target) {
			target = path.Join(path.Dir(file), target)
		}
		if !strings.HasPrefix(path.Clean(target), letsencryptArchive) {
			return Certificate{}, fmt.Errorf("%s links to %s, outside %s", file, target, letsencryptArchive)
		}
		file = path.Clean(target)
	}
	content, _, exists, err := probe.ReadFile(ctx, file)
	if err != nil || !exists {
		return Certificate{}, err
	}
	return ParseCertificate(content), nil
}

// ParseCertificate reads the names and expiry of a PEM certificate; one
// that can't be read counts as missing.
func ParseCertificate(content []byte) Certificate {
	block, _ := pem.Decode(content)
	if block == nil {
		return Certificate{}
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return Certificate{}
	}
	return Certificate{Exists: true, Names: cert.DNSNames, NotAfter: cert.NotAfter}
}

func (pl *planner) planCert(s SiteSettings, cert Certificate) {
	names := strings.Join(s.Names(), " and ")
	// No Path: the certificate is got through certbot's nginx plugin.
	c := Change{Kind: StepCertbotCert, Domain: s.Domain, Domains: s.Names(), Staging: s.Staging,
		Summary: "Get a certificate for " + names + " from Let's Encrypt (a test run against its staging service first)"}
	if s.Staging {
		c.Summary = "Get a test certificate for " + names + " from Let's Encrypt's staging service (browsers don't trust it)"
	}
	if cert.Exists {
		// Adding www to a certificate in use: undo can't take it back
		// without breaking the names it already had, so it keeps it.
		c.Expand = true
		c.Summary = "Add " + names + " to the existing certificate for " + s.Domain
	}
	pl.change(c)
}

// renewHook makes certbot reload Nginx after each renewal.
func (pl *planner) renewHook() error {
	script := "#!/bin/sh\n" + managedMarker("#", pl.recipe.ID) + "# certbot runs this after renewing a certificate, so Nginx serves the new one.\n" +
		"nginx -t -q && systemctl reload nginx\n"
	return planWrite(pl.ctx, pl.plan, Step{Kind: StepFileWrite, Path: renewHook, Mode: "0755", Parents: true}, script, pl.probe)
}

// siteCheck asks the site for a page through this server, the way a
// visitor would: the certificate must be valid and the upstream must answer.
func (pl *planner) siteCheck(s SiteSettings) {
	scheme := "http"
	if s.HTTPS {
		scheme = "https"
	}
	url := scheme + "://" + s.Domain + "/"
	expect := 0
	if s.Upstream == UpstreamPanel {
		// / is 404 by design; the panel's liveness answers 200 only when
		// the API itself is behind the path.
		url = scheme + "://" + s.Domain + s.BasePath + "/api/v1/liveness"
		expect = 200
	}
	pl.change(Change{Kind: StepHTTPCheck, URL: url, ConnectTo: "127.0.0.1", Insecure: s.Staging, Expect: expect,
		Summary: "Check that " + url + " answers through Nginx, with a valid certificate; if not, undo everything above"})
}

// siteRemove plans taking a managed site away: link, vhost, and the
// certificate if asked. The site's folder and files are never deleted.
func (pl *planner) siteRemove(Step) error {
	domain := pl.values["domain"].(string)
	layout, _, err := pl.siteFileFor(domain, "")
	if err != nil {
		return err
	}
	content, mode, exists, err := pl.probe.ReadFile(pl.ctx, layout.file)
	if err != nil {
		return err
	}
	if !exists {
		pl.unchanged("There is no site for " + domain)
		return nil
	}
	if meta, ok := ParseSiteMeta(string(content)); !ok || meta.Domain != domain {
		return &BlockedError{Reason: layout.file + " wasn't made by the panel, so the panel won't delete it."}
	}
	if err := pl.siteLink(layout, false); err != nil {
		return err
	}
	prev := string(content)
	pl.change(Change{Kind: StepFileRemove, Path: layout.file, Previous: &prev, Mode: modeString(mode), Summary: "Delete " + layout.file})
	pl.nginxApply()
	if pl.values["delete_cert"].(bool) {
		cert, err := pl.certificate(domain)
		if err != nil {
			return err
		}
		if cert.Exists {
			pl.change(Change{Kind: StepCertbotDelete, Domain: domain, Summary: "Delete the certificate for " + domain + " (this can't be undone)"})
		}
	}
	if meta, _ := ParseSiteMeta(prev); meta.Upstream == UpstreamFolder {
		pl.unchanged(meta.Root() + " and its files are kept")
	}
	return nil
}
