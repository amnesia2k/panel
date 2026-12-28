package recipes

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"io"
	"io/fs"
	"math/big"
	"slices"
	"strings"
	"testing"
	"time"
)

const (
	// A new site's file is named after the domain's first label.
	siteConf = sitesAvailable + "app"
	siteLink = sitesEnabled + "app"
	siteCert = letsencryptLive + "app.example.com/cert.pem"
)

// siteMachine is a server with Nginx and Certbot whose DNS points here.
func siteMachine() *webMachine {
	m := newWebMachine()
	m.packages["nginx"] = true
	m.packages["certbot"] = true
	m.dns["app.example.com"] = []string{"203.0.113.10"}
	m.dns["www.app.example.com"] = []string{"203.0.113.10"}
	return m
}

func siteInputs(extra map[string]any) map[string]any {
	in := map[string]any{"domain": "app.example.com", "port": float64(3000)}
	for k, v := range extra {
		in[k] = v
	}
	return in
}

// testCert is a PEM certificate for names, as certbot would leave it.
func testCert(t *testing.T, names ...string) string {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: names[0]}, DNSNames: names,
		NotBefore: time.Now(), NotAfter: time.Now().Add(90 * 24 * time.Hour)}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}))
}

func TestNewHTTPSSiteGetsItsCertificateBeforeServingHTTPS(t *testing.T) {
	p, err := plan(t, "site", siteInputs(nil), siteMachine())
	if err != nil {
		t.Fatal(err)
	}
	// The certificate first (certbot's nginx plugin answers the challenge
	// itself), then the simple vhost and its link, then certbot adds HTTPS
	// to it, and only then the panel's own nginx -t and reload.
	want := []StepKind{StepCertbotCert, StepFileWrite, StepFileSymlink, StepCertbotInstall, StepFileWrite, StepNginxTest, StepNginxReload, StepHTTPCheck}
	if got := kinds(p); !slices.Equal(got, want) {
		t.Fatalf("kinds\n got %v\nwant %v", got, want)
	}
	vhost := p.Changes[1]
	if vhost.Path != siteConf || strings.Contains(vhost.Content, "listen 443") || strings.Contains(vhost.Content, "acme-challenge") {
		t.Fatalf("the vhost is the simple one, HTTPS left to certbot:\n%s", vhost.Content)
	}
	if !strings.Contains(vhost.Content, "proxy_pass http://127.0.0.1:3000;") || !strings.Contains(vhost.Content, "proxy_set_header Connection 'upgrade';") {
		t.Fatalf("proxy:\n%s", vhost.Content)
	}
	if c := p.Changes[0]; c.Path != "" || c.Staging || c.Expand || !slices.Equal(c.Domains, []string{"app.example.com"}) {
		t.Fatalf("cert %+v", c)
	}
	if c := p.Changes[3]; c.Path != siteConf || c.Domain != "app.example.com" {
		t.Fatalf("install %+v", c)
	}
	if c := p.Changes[7]; c.URL != "https://app.example.com/" || c.ConnectTo != "127.0.0.1" || c.Expect != 0 || c.Insecure {
		t.Fatalf("check %+v", c)
	}
	if p.Changes[4].Path != renewHook || !strings.HasPrefix(p.Changes[4].Content, "#!/bin/sh\n") {
		t.Fatalf("renew hook %+v", p.Changes[4])
	}
	meta, ok := ParseSiteMeta(vhost.Content)
	if !ok || meta.Domain != "app.example.com" || meta.Port != 3000 || !meta.HTTPS || !meta.Enabled || meta.Source == "" {
		t.Fatalf("meta %+v %v", meta, ok)
	}
}

func TestSiteGuards(t *testing.T) {
	m := siteMachine()
	delete(m.packages, "nginx")
	var blocked *BlockedError
	if _, err := plan(t, "site", siteInputs(nil), m); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "Web server") {
		t.Fatalf("no nginx: %v", err)
	}

	m = siteMachine()
	m.dns["app.example.com"] = []string{"198.51.100.7"}
	if _, err := plan(t, "site", siteInputs(nil), m); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "198.51.100.7") {
		t.Fatalf("dns elsewhere: %v", err)
	}
	// Plain HTTP doesn't need DNS yet.
	if _, err := plan(t, "site", siteInputs(map[string]any{"https": false}), m); err != nil {
		t.Fatalf("http only: %v", err)
	}

	// Another config, through its sites-enabled link, already serves it.
	m = siteMachine()
	m.dirs[sitesEnabled] = []string{"shop"}
	m.links[sitesEnabled+"shop"] = "../sites-available/shop"
	m.files[sitesAvailable+"shop"] = "server {\n  listen 80;\n  server_name shop.example.com app.example.com;\n}\n"
	if _, err := plan(t, "site", siteInputs(nil), m); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "sites-enabled/shop") {
		t.Fatalf("taken: %v", err)
	}

	// A file at the site's own path that the panel didn't write.
	m = siteMachine()
	m.files[siteConf] = "server { server_name other; }\n"
	var nameErrs InputErrors
	if _, err := plan(t, "site", siteInputs(nil), m); !errors.As(err, &nameErrs) || nameErrs[0].Field != "file_name" {
		t.Fatalf("foreign file: %v", err)
	}
	// Another name for the file plans the site beside it.
	if p, err := plan(t, "site", siteInputs(map[string]any{"file_name": "app2"}), m); err != nil || p.Changes[1].Path != sitesAvailable+"app2" {
		t.Fatalf("other name: %v", err)
	}
	// The same short name as another domain's site is refused.
	m = siteMachine()
	other, _ := RenderVhost("site", SiteSettings{Domain: "app.example.org", File: "app", Upstream: UpstreamPort, Port: 4000, MaxUploadMB: 10, Enabled: true}, false)
	m.files[siteConf] = other
	if _, err := plan(t, "site", siteInputs(nil), m); !errors.As(err, &nameErrs) || !strings.Contains(nameErrs[0].Message, "app.example.org") {
		t.Fatalf("name taken by another site: %v", err)
	}

	var inputErrs InputErrors
	for _, in := range []map[string]any{
		{"domain": "App.Example.com"}, {"domain": "localhost"}, {"domain": "www.example.com"},
		{"upstream": "address"}, {"port": float64(8443)},
	} {
		if _, err := plan(t, "site", siteInputs(in), siteMachine()); !errors.As(err, &inputErrs) {
			t.Errorf("%v: want an input error, got %v", in, err)
		}
	}
}

func TestAppliedSiteIsDoneAndWWWExpandsTheLiveCertificate(t *testing.T) {
	m := siteMachine()
	p, err := plan(t, "site", siteInputs(nil), m)
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range p.Changes {
		if c.Kind == StepFileWrite {
			m.files[c.Path] = c.Content
		}
	}
	m.modes = map[string]fs.FileMode{renewHook: 0o755}
	m.links[siteLink] = siteConf
	m.files[siteCert] = testCert(t, "app.example.com")
	// What certbot.install leaves in the file.
	m.files[siteConf] += "server {\n    listen 443 ssl; # managed by Certbot\n    ssl_certificate /etc/letsencrypt/live/app.example.com/fullchain.pem; # managed by Certbot\n}\n"

	again, err := plan(t, "site", siteInputs(nil), m)
	if err != nil || again.State() != StateDone {
		t.Fatalf("re-plan: %v %v %v", kinds(again), again.State(), err)
	}

	// Ticking www: certbot expands the certificate while the live file is
	// still on disk, then the new file gets HTTPS from certbot.
	www, err := plan(t, "site", siteInputs(map[string]any{"www": true}), m)
	if err != nil {
		t.Fatal(err)
	}
	want := []StepKind{StepCertbotCert, StepFileWrite, StepCertbotInstall, StepNginxTest, StepNginxReload, StepHTTPCheck}
	if got := kinds(www); !slices.Equal(got, want) {
		t.Fatalf("www kinds %v", got)
	}
	if c := www.Changes[0]; !c.Expand || !slices.Equal(c.Domains, []string{"app.example.com", "www.app.example.com"}) {
		t.Fatalf("expand %+v", c)
	}
	if !strings.Contains(www.Changes[1].Content, "server_name app.example.com www.app.example.com;") {
		t.Fatalf("www names:\n%s", www.Changes[1].Content)
	}

	// Turning it off removes the link only.
	off, err := plan(t, "site", siteInputs(map[string]any{"enabled": false}), m)
	if err != nil {
		t.Fatal(err)
	}
	if got := kinds(off); !slices.Contains(got, StepFileUnlink) || slices.Contains(got, StepHTTPCheck) || slices.Contains(got, StepCertbotCert) {
		t.Fatalf("off kinds %v", got)
	}
}

func TestStaticSiteKeepsAnExistingPage(t *testing.T) {
	m := siteMachine()
	in := siteInputs(map[string]any{"upstream": "folder", "https": false})
	p, err := plan(t, "site", in, m)
	if err != nil {
		t.Fatal(err)
	}
	var page, conf *Change
	for i, c := range p.Changes {
		switch c.Path {
		case "/var/www/app.example.com/index.html":
			page = &p.Changes[i]
		case siteConf:
			conf = &p.Changes[i]
		}
	}
	if page == nil || conf == nil || !strings.Contains(conf.Content, "root /var/www/app.example.com;") ||
		strings.Contains(conf.Content, "proxy_pass") || slices.Contains(kinds(p), StepCertbotCert) {
		t.Fatalf("static plan %v", kinds(p))
	}
	m.files["/var/www/app.example.com/index.html"] = "mine"
	again, _ := plan(t, "site", in, m)
	for _, c := range again.Changes {
		if strings.HasSuffix(c.Path, "index.html") {
			t.Fatal("an existing page must never be replaced")
		}
	}
}

func TestSiteRemove(t *testing.T) {
	m := siteMachine()
	vhost, err := RenderVhost("site", SiteSettings{Domain: "app.example.com", Upstream: UpstreamPort, Port: 3000, MaxUploadMB: 10, Enabled: true}, false)
	if err != nil {
		t.Fatal(err)
	}
	m.files[siteConf] = vhost
	m.links[siteLink] = siteConf
	m.files[siteCert] = testCert(t, "app.example.com")
	p, err := plan(t, "site-remove", map[string]any{"domain": "app.example.com", "delete_cert": true}, m)
	if err != nil {
		t.Fatal(err)
	}
	want := []StepKind{StepFileUnlink, StepFileRemove, StepNginxTest, StepNginxReload, StepCertbotDelete}
	if got := kinds(p); !slices.Equal(got, want) {
		t.Fatalf("kinds %v", got)
	}

	// A file the panel didn't make is never found as the site, so never deleted.
	m.files[siteConf] = "server { server_name app.example.com; }\n"
	if p, err := plan(t, "site-remove", map[string]any{"domain": "app.example.com"}, m); err != nil || len(p.Changes) != 0 {
		t.Fatalf("foreign vhost must not be deleted: %v %+v", err, p)
	}
	legacy := sitesAvailable + "app.example.com.conf"
	m.files[legacy] = "server { server_name app.example.com; }\n"
	var blocked *BlockedError
	if _, err := plan(t, "site-remove", map[string]any{"domain": "app.example.com"}, m); !errors.As(err, &blocked) {
		t.Fatalf("foreign vhost at the old name must not be deleted: %v", err)
	}
}

func TestApplyCertbotTriesStagingFirstAndChecksTheSite(t *testing.T) {
	rec := &recorder{status: 200}
	a := &Applier{Exec: rec, Probe: siteMachine()}
	c := Change{Kind: StepCertbotCert, Domain: "app.example.com", Domains: []string{"app.example.com", "www.app.example.com"}, Path: acmeWebroot}
	undo, err := a.Apply(context.Background(), c, io.Discard)
	if err != nil || undo.Kind != undoCertDelete || len(rec.argv) != 2 {
		t.Fatalf("%v %+v %v", err, undo, rec.argv)
	}
	if !slices.Contains(rec.argv[0], "--dry-run") || slices.Contains(rec.argv[1], "--dry-run") ||
		strings.Count(strings.Join(rec.argv[1], " "), "--domain") != 2 {
		t.Fatalf("argv %v", rec.argv)
	}

	c.Expand = true
	if undo, _ := a.Apply(context.Background(), c, io.Discard); undo.Kind != undoNone {
		t.Fatalf("an expanded certificate must be kept on undo: %+v", undo)
	}

	check := Change{Kind: StepHTTPCheck, URL: "https://app.example.com/", ConnectTo: "127.0.0.1"}
	rec.status = 404
	if _, err := a.Apply(context.Background(), check, io.Discard); err != nil {
		t.Fatalf("a 404 is the app answering: %v", err)
	}
	rec.status = 502
	if _, err := a.Apply(context.Background(), check, io.Discard); err == nil || !strings.Contains(err.Error(), "isn't answering") {
		t.Fatalf("502: %v", err)
	}
}

func TestApplyUnlinkOnlyRemovesLinks(t *testing.T) {
	m := siteMachine()
	m.links[siteLink] = siteConf
	rec := &recorder{}
	a := &Applier{Exec: rec, Probe: m}
	undo, err := a.Apply(context.Background(), Change{Kind: StepFileUnlink, Path: siteLink, Target: siteConf}, io.Discard)
	if err != nil || undo.Kind != undoSymlinkCreate || undo.Target != siteConf {
		t.Fatalf("%v %+v", err, undo)
	}
	m.links[siteLink] = "" // a regular file
	if _, err := a.Apply(context.Background(), Change{Kind: StepFileUnlink, Path: siteLink}, io.Discard); err == nil {
		t.Fatal("a regular file must not be removed as a link")
	}
}

func TestValidAddressAndServerNames(t *testing.T) {
	for s, want := range map[string]bool{
		"10.0.0.5:8080": true, "backend.internal:3000": true, "[2001:db8::1]:80": true,
		"10.0.0.5": false, "host:0": false, "host:080": false, "a b:80": false, ":80": false, "host:99999": false,
	} {
		if ValidAddress(s) != want {
			t.Errorf("%q: want %v", s, want)
		}
	}
	conf := "server {\n  server_name a.com www.a.com;\n  # server_name b.com;\n  server_names_hash_bucket_size 64;\n}\n"
	if got := ServerNames(conf); !slices.Equal(got, []string{"a.com", "www.a.com"}) {
		t.Fatalf("names %v", got)
	}
}

func TestListSitesShowsManagedAndOtherSites(t *testing.T) {
	m := siteMachine()
	vhost, err := RenderVhost("site", SiteSettings{Domain: "app.example.com", Upstream: UpstreamPort, Port: 3000, HTTPS: true, MaxUploadMB: 10, Enabled: true}, true)
	if err != nil {
		t.Fatal(err)
	}
	m.files[siteConf] = vhost
	m.files[siteCert] = testCert(t, "app.example.com")
	m.files[sitesAvailable+"legacy"] = "server {\n  server_name shop.example.com;\n}\n"
	m.files[sitesAvailable+"off"] = "server {\n  server_name old.example.com;\n}\n"
	m.dirs[sitesAvailable] = []string{"app.example.com.conf", "legacy", "off"}
	m.dirs[sitesEnabled] = []string{"app.example.com.conf", "legacy"}
	m.links[siteLink] = siteConf
	m.links[sitesEnabled+"legacy"] = "../sites-available/legacy"
	m.dirs[nginxConfD] = []string{"panel-maps.conf"}

	layout, files, err := ListSites(context.Background(), m)
	if err != nil || layout != LayoutSitesEnabled || len(files) != 3 {
		t.Fatalf("%s %+v %v", layout, files, err)
	}
	byFile := map[string]SiteFile{}
	for _, f := range files {
		byFile[f.File] = f
	}
	app := byFile[siteConf]
	if app.Settings == nil || !app.Enabled || app.Certificate == nil || app.Certificate.Names[0] != "app.example.com" {
		t.Fatalf("managed %+v", app)
	}
	if l := byFile[sitesAvailable+"legacy"]; l.Settings != nil || !l.Enabled || !slices.Equal(l.Names, []string{"shop.example.com"}) {
		t.Fatalf("legacy %+v", l)
	}
	if o := byFile[sitesAvailable+"off"]; o.Enabled {
		t.Fatalf("an unlinked site isn't enabled: %+v", o)
	}

	delete(m.packages, "nginx")
	if layout, _, _ := ListSites(context.Background(), m); layout != LayoutMissing {
		t.Fatalf("no nginx: %s", layout)
	}
}

func TestSiteCompressesTextWhenAsked(t *testing.T) {
	for _, on := range []bool{true, false} {
		p, err := plan(t, "site", siteInputs(map[string]any{"https": false, "compress": on}), siteMachine())
		if err != nil {
			t.Fatal(err)
		}
		vhost := p.Changes[slices.IndexFunc(p.Changes, func(c Change) bool { return c.Path == siteConf })].Content
		if strings.Contains(vhost, "gzip on;") != on {
			t.Fatalf("compress %v:\n%s", on, vhost)
		}
		if on && strings.Contains(vhost, "text/html") {
			t.Fatal("text/html is always compressed; listing it makes nginx -t warn")
		}
		if meta, _ := ParseSiteMeta(vhost); meta.Compress != on {
			t.Fatalf("settings line: %+v", meta)
		}
	}
}

func TestSiteRefusesWhenAnotherProgramHoldsPort80(t *testing.T) {
	m := siteMachine()
	m.ports = []ListeningPort{{Port: 80, Address: "0.0.0.0", Program: "apache2"}, {Port: 3000, Address: "127.0.0.1", Program: "node"}}
	_, err := plan(t, "site", siteInputs(nil), m)
	var blocked *BlockedError
	if !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "apache2 already listens on port 80") {
		t.Fatalf("want blocked by apache2, got %v", err)
	}

	m.ports[0].Program = "nginx"
	if _, err := plan(t, "site", siteInputs(nil), m); err != nil {
		t.Fatalf("Nginx on 80 is expected: %v", err)
	}
}

func TestSiteWarnsWhenNothingListensOnTheAppPort(t *testing.T) {
	m := siteMachine()
	p, err := plan(t, "site", siteInputs(nil), m)
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Warnings) != 1 || !strings.Contains(p.Warnings[0], "Nothing listens on port 3000") {
		t.Fatalf("warnings: %v", p.Warnings)
	}
	hash := p.Hash()

	m.ports = []ListeningPort{{Port: 3000, Address: "127.0.0.1", Program: "node"}}
	p, err = plan(t, "site", siteInputs(nil), m)
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Warnings) != 0 {
		t.Fatalf("warnings: %v", p.Warnings)
	}
	if p.Hash() != hash {
		t.Fatal("a warning must not change the plan's hash: starting the app between preview and apply is fine")
	}
}
