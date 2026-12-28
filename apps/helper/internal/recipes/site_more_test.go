package recipes

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"slices"
	"strings"
	"testing"
)

func vhostOf(t *testing.T, p *Plan) string {
	t.Helper()
	var last string
	for _, c := range p.Changes {
		if c.Path == siteConf && c.Kind == StepFileWrite {
			last = c.Content
		}
	}
	if last == "" {
		t.Fatalf("no vhost in %v", kinds(p))
	}
	return last
}

func TestExtraDomainsRedirectAndShareTheCertificate(t *testing.T) {
	m := siteMachine()
	m.dns["app.example.org"] = []string{"203.0.113.10"}
	_, err := plan(t, "site", siteInputs(map[string]any{"aliases": "app.example.org, www.app.example.org"}), m)
	var inputErrs InputErrors
	if !errors.As(err, &inputErrs) {
		// www.app.example.org has no DNS record here: that's a guard, not an input error.
		var blocked *BlockedError
		if !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "www.app.example.org") {
			t.Fatalf("want the DNS guard for the second alias, got %v", err)
		}
	}
	p, err := plan(t, "site", siteInputs(map[string]any{"aliases": "app.example.org"}), m)
	if err != nil {
		t.Fatal(err)
	}
	cert := p.Changes[slices.IndexFunc(p.Changes, func(c Change) bool { return c.Kind == StepCertbotCert })]
	if !slices.Equal(cert.Domains, []string{"app.example.com", "app.example.org"}) {
		t.Fatalf("certificate names %v", cert.Domains)
	}
	vhost := vhostOf(t, p)
	// One server block for every name (certbot adds HTTPS to it); the extra
	// domain is sent to the main one over whichever scheme it came in on.
	if !strings.Contains(vhost, "server_name app.example.com app.example.org;") ||
		!strings.Contains(vhost, "if ($host != app.example.com) {\n        return 301 $scheme://app.example.com$request_uri;") {
		t.Fatalf("vhost:\n%s", vhost)
	}

	for _, bad := range []string{"app.example.com", "www.app.example.com", "Shop.example.com", "localhost"} {
		if _, err := plan(t, "site", siteInputs(map[string]any{"www": true, "aliases": bad}), siteMachine()); !errors.As(err, &inputErrs) {
			t.Errorf("%s: want an input error, got %v", bad, err)
		}
	}
}

func TestProtectedSiteHashesThePasswordWhileApplying(t *testing.T) {
	m := siteMachine()
	in := siteInputs(map[string]any{"https": false, "auth_user": "team"})
	var inputErrs InputErrors
	if _, err := plan(t, "site", in, m); !errors.As(err, &inputErrs) || inputErrs[0].Field != "auth_password" {
		t.Fatalf("a login needs a password: %v", err)
	}
	in["auth_password"] = "a long team password"
	p, err := plan(t, "site", in, m)
	if err != nil {
		t.Fatal(err)
	}
	auth := p.Changes[slices.IndexFunc(p.Changes, func(c Change) bool { return c.Kind == StepSiteAuth })]
	if auth.Path != siteAuthDir+"app.example.com.htpasswd" || auth.Owner != "www-data" || auth.Mode != "0440" || auth.Content != "" {
		t.Fatalf("auth change %+v", auth)
	}
	if b, _ := json.Marshal(p.Changes); strings.Contains(string(b), "a long team password") {
		t.Fatal("the password must not be in the plan")
	}
	vhost := vhostOf(t, p)
	// No challenge location to exempt: certbot's nginx plugin answers the
	// challenge with "return 200", before the login is asked for.
	if !strings.Contains(vhost, "auth_basic \"app.example.com\";") || strings.Contains(vhost, "acme-challenge") {
		t.Fatalf("vhost:\n%s", vhost)
	}
	if slices.Index(kinds(p), StepSiteAuth) > slices.Index(kinds(p), StepNginxTest) {
		t.Fatal("the password file must exist before nginx -t")
	}

	rec := &recorder{}
	if _, err := (&Applier{Exec: rec, Probe: m}).Apply(context.Background(), auth, io.Discard); err != nil {
		t.Fatal(err)
	}
	written := rec.files[auth.Path]
	user, hash, _ := strings.Cut(strings.TrimSpace(written), ":")
	if user != "team" || !passwordMatches(hash, "a long team password") {
		t.Fatalf("htpasswd %q", written)
	}

	// The same password again changes nothing; leaving it empty keeps it.
	m.files[auth.Path] = written
	for _, pw := range []string{"a long team password", ""} {
		in["auth_password"] = pw
		p, err = plan(t, "site", in, m)
		if err != nil || slices.ContainsFunc(p.Changes, func(c Change) bool { return c.Kind == StepSiteAuth }) {
			t.Fatalf("%q: %v %v", pw, kinds(p), err)
		}
	}
	// Making the site public again removes the file.
	delete(in, "auth_password")
	in["auth_user"] = ""
	p, err = plan(t, "site", in, m)
	if err != nil || !slices.ContainsFunc(p.Changes, func(c Change) bool { return c.Kind == StepFileRemove && c.Path == auth.Path }) {
		t.Fatalf("%v %v", kinds(p), err)
	}
}

func TestAdoptTurnsOffTheOldConfiguration(t *testing.T) {
	m := siteMachine()
	m.dirs[sitesEnabled] = []string{"shop"}
	m.links[sitesEnabled+"shop"] = "/etc/nginx/sites-available/shop"
	m.files["/etc/nginx/sites-available/shop"] = "server {\n  listen 80;\n  server_name app.example.com;\n}\n"
	in := siteInputs(map[string]any{"replace_existing": true})
	p, err := plan(t, "site", in, m)
	if err != nil {
		t.Fatal(err)
	}
	if p.Changes[0].Kind != StepFileUnlink || p.Changes[0].Path != sitesEnabled+"shop" {
		t.Fatalf("the old link goes first: %v", kinds(p))
	}

	// It also serves another domain: replacing it would take that down.
	m.files["/etc/nginx/sites-available/shop"] = "server {\n  server_name app.example.com blog.example.com;\n}\n"
	var blocked *BlockedError
	if _, err := plan(t, "site", in, m); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "blog.example.com") {
		t.Fatalf("want blocked on blog.example.com, got %v", err)
	}

	// A plain file in conf.d is removed, with its content kept for undo.
	m = siteMachine()
	m.dirs[nginxConfD] = []string{"app.conf"}
	m.files[nginxConfD+"app.conf"] = "server {\n  server_name app.example.com;\n}\n"
	p, err = plan(t, "site", in, m)
	if err != nil {
		t.Fatal(err)
	}
	if c := p.Changes[0]; c.Kind != StepFileRemove || c.Path != nginxConfD+"app.conf" || c.Previous == nil {
		t.Fatalf("first change %+v", c)
	}
}

func TestRenewNeedsAnHTTPSSiteWithACertificate(t *testing.T) {
	m := siteMachine()
	var blocked *BlockedError
	if _, err := plan(t, "site-renew", map[string]any{"domain": "app.example.com"}, m); !errors.As(err, &blocked) {
		t.Fatalf("no site: %v", err)
	}
	vhost, err := RenderVhost("site", SiteSettings{Domain: "app.example.com", Upstream: UpstreamPort, Port: 3000, HTTPS: true, MaxUploadMB: 10, Enabled: true}, true)
	if err != nil {
		t.Fatal(err)
	}
	m.files[siteConf] = vhost
	if _, err := plan(t, "site-renew", map[string]any{"domain": "app.example.com"}, m); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "no certificate") {
		t.Fatalf("no certificate: %v", err)
	}
	m.files[siteCert] = testCert(t, "app.example.com")
	p, err := plan(t, "site-renew", map[string]any{"domain": "app.example.com"}, m)
	if err != nil || len(p.Changes) != 1 || p.Changes[0].Kind != StepCertbotRenew {
		t.Fatalf("%v %v", kinds(p), err)
	}
	rec := &recorder{}
	if _, err := (&Applier{Exec: rec, Probe: m}).Apply(context.Background(), p.Changes[0], io.Discard); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(rec.argv[0], " "); got != certbotBin+" renew --cert-name app.example.com --force-renewal --non-interactive" {
		t.Fatalf("argv %s", got)
	}
}

// certbot's live/<domain>/cert.pem is a relative link into archive/: the
// re-plan after a real certificate must read through it, or it finds the
// certificate unreadable and undoes a site that works.
func TestReadCertificateFollowsCertbotsLink(t *testing.T) {
	m := siteMachine()
	archived := "/etc/letsencrypt/archive/app.example.com/cert1.pem"
	m.links[siteCert] = "../../archive/app.example.com/cert1.pem"
	m.files[archived] = testCert(t, "app.example.com")
	cert, err := ReadCertificate(context.Background(), m, "app.example.com")
	if err != nil || !cert.Exists || !slices.Contains(cert.Names, "app.example.com") {
		t.Fatalf("got %+v %v", cert, err)
	}

	m.links[siteCert] = "/etc/shadow"
	if _, err := ReadCertificate(context.Background(), m, "app.example.com"); err == nil {
		t.Fatal("a link out of archive/ must be refused")
	}
}

func TestVhostWritesTheSitesOwnLogs(t *testing.T) {
	vhost, err := RenderVhost("site", SiteSettings{Domain: "app.example.com", Upstream: UpstreamPort, Port: 3000, HTTPS: true, MaxUploadMB: 10, Enabled: true}, false)
	if err != nil {
		t.Fatal(err)
	}
	// Sites › Logs reads them; certbot keeps them in the block it adds
	// HTTPS to.
	for _, want := range []string{"access_log /var/log/nginx/app.example.com.access.log;", "error_log /var/log/nginx/app.example.com.error.log;"} {
		if !strings.Contains(vhost, want) {
			t.Errorf("missing %q in\n%s", want, vhost)
		}
	}
}

// The file the panel writes is the one people write before certbot: one
// server block, the usual proxy headers, nothing certbot adds itself.
func TestVhostIsTheSimpleTemplate(t *testing.T) {
	s := SiteSettings{Domain: "api.example.com", Upstream: UpstreamPort, Port: 3300, HTTPS: true, MaxUploadMB: 1, Enabled: true}
	vhost, err := RenderVhost("site", s, false)
	if err != nil {
		t.Fatal(err)
	}
	want := `server {
    listen 80;
    listen [::]:80;
    server_name api.example.com;

    # Panel's Sites › Logs reads these two files.
    access_log /var/log/nginx/api.example.com.access.log;
    error_log /var/log/nginx/api.example.com.error.log;

    location / {
        proxy_pass http://127.0.0.1:3300;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
    }
}
`
	if body := CustomBody(vhost) + "\n"; body != want {
		t.Fatalf("vhost:\n%s", vhost)
	}
	meta, _ := ParseSiteMeta(vhost)
	if meta.Source != bodySource(want) {
		t.Fatalf("source %q", meta.Source)
	}
	// A certificate still renewed the old way keeps its challenge folder.
	old, _ := RenderVhost("site", s, true)
	if !strings.Contains(old, "location ^~ /.well-known/acme-challenge/ {\n        root /var/www/_letsencrypt;") {
		t.Fatalf("webroot renewal:\n%s", old)
	}
}

// A form-made site certbot has added HTTPS to stays as it is while the
// form makes the same file; a change in the form writes the simple file
// again, and certbot adds HTTPS to it again.
func TestCertbotEditedSiteIsKept(t *testing.T) {
	m := appRunning()
	in := siteInputs(nil)
	p, err := plan(t, "site", in, m)
	if err != nil {
		t.Fatal(err)
	}
	want := []StepKind{StepCertbotCert, StepFileWrite, StepFileSymlink, StepCertbotInstall, StepFileWrite, StepNginxTest, StepNginxReload, StepHTTPCheck}
	if got := kinds(p); !slices.Equal(got, want) {
		t.Fatalf("kinds\n got %v\nwant %v", got, want)
	}
	applyWrites(m, p)
	m.links[siteLink] = siteConf
	m.files[siteCert] = testCert(t, "app.example.com")
	// What certbot does to the file.
	m.files[siteConf] = strings.Replace(m.files[siteConf], "    location / {",
		"    listen 443 ssl; # managed by Certbot\n    ssl_certificate /etc/letsencrypt/live/app.example.com/fullchain.pem; # managed by Certbot\n\n    location / {", 1)
	again, err := plan(t, "site", in, m)
	if err != nil || len(again.Changes) != 0 {
		t.Fatalf("re-plan: %v %v", err, kinds(again))
	}
	in["max_upload"] = float64(50)
	changed, err := plan(t, "site", in, m)
	if err != nil {
		t.Fatal(err)
	}
	want = []StepKind{StepFileWrite, StepCertbotInstall, StepNginxTest, StepNginxReload, StepHTTPCheck}
	if got := kinds(changed); !slices.Equal(got, want) {
		t.Fatalf("after a form change\n got %v\nwant %v", got, want)
	}
}
