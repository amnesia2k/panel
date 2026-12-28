package recipes

import (
	"context"
	"io"
	"io/fs"
	"slices"
	"strings"
	"testing"
)

// customConf is what a person might write after the form: the panel's
// HTTPS vhost plus a header a CDN wants.
const customConf = `server {
    listen 80;
    server_name app.example.com;

    location ^~ /.well-known/acme-challenge/ {
        root /var/www/_letsencrypt;
    }

    location / {
        return 301 https://app.example.com$request_uri;
    }
}

server {
    listen 443 ssl;
    server_name app.example.com;
    ssl_certificate /etc/letsencrypt/live/app.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/app.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header CF-Connecting-IP $remote_addr;
    }
}`

// appRunning is siteMachine with the app listening, so the plan has no
// warning of its own.
func appRunning() *webMachine {
	m := siteMachine()
	m.ports = []ListeningPort{{Port: 3000}}
	return m
}

func TestCustomConfigIsWrittenAfterTheCertificate(t *testing.T) {
	m := appRunning()
	p, err := plan(t, "site", siteInputs(map[string]any{"custom_config": customConf}), m)
	if err != nil {
		t.Fatal(err)
	}
	// The text already carries the certificate's lines: certbot gets the
	// certificate first, and has nothing to add to the file after.
	want := []StepKind{StepCertbotCert, StepFileWrite, StepFileSymlink, StepFileWrite, StepNginxTest, StepNginxReload, StepHTTPCheck}
	if got := kinds(p); !slices.Equal(got, want) {
		t.Fatalf("kinds\n got %v\nwant %v", got, want)
	}
	final := p.Changes[1]
	if final.Path != siteConf || !strings.HasSuffix(final.Content, customConf+"\n") || !strings.Contains(final.Summary, "your configuration") {
		t.Fatalf("final:\n%s", final.Content)
	}
	meta, ok := ParseSiteMeta(final.Content)
	if !ok || !meta.Custom || meta.File != "app" {
		t.Fatalf("meta %+v", meta)
	}
	if len(p.Warnings) != 0 {
		t.Fatalf("warnings %v", p.Warnings)
	}

	// Applied: the same text plans nothing, and the list gives it back.
	applyWrites(m, p)
	m.links[siteLink] = siteConf
	m.files[siteCert] = testCert(t, "app.example.com")
	again, err := plan(t, "site", siteInputs(map[string]any{"custom_config": customConf}), m)
	if err != nil || len(again.Changes) != 0 {
		t.Fatalf("re-plan: %v %v", err, kinds(again))
	}
	_, files, err := ListSites(context.Background(), m)
	if err != nil || len(files) != 1 || files[0].Config != customConf {
		t.Fatalf("list: %v %+v", err, files)
	}
	// Pasting the header lines back changes nothing: they are the panel's.
	pasted, err := plan(t, "site", siteInputs(map[string]any{"custom_config": final.Content}), m)
	if err != nil || len(pasted.Changes) != 0 {
		t.Fatalf("pasted header: %v %v", err, kinds(pasted))
	}
	// Empty rebuilds it from the form.
	rebuilt, err := plan(t, "site", siteInputs(nil), m)
	if err != nil || len(rebuilt.Changes) == 0 || strings.Contains(rebuilt.Changes[0].Content, "CF-Connecting-IP") {
		t.Fatalf("rebuild: %v %v", err, kinds(rebuilt))
	}
}

func TestCustomConfigWarnings(t *testing.T) {
	p, err := plan(t, "site", siteInputs(map[string]any{"custom_config": "server {\n    listen 80;\n    server_name other.example.com;\n}"}), appRunning())
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Warnings) != 1 || !strings.Contains(p.Warnings[0], "app.example.com") {
		t.Fatalf("warnings %v", p.Warnings)
	}
	// A certificate certbot renews through the old challenge folder needs
	// the folder served.
	m := appRunning()
	m.files[letsencryptRenewal+"app.example.com.conf"] = "[renewalparams]\nauthenticator = webroot\n"
	p, err = plan(t, "site", siteInputs(map[string]any{"custom_config": "server {\n    server_name app.example.com;\n}"}), m)
	if err != nil || len(p.Warnings) != 1 || !strings.Contains(p.Warnings[0], "acme-challenge") {
		t.Fatalf("webroot renewal: %v %v", err, p.Warnings)
	}
}

// A hand-written site without HTTPS lines gets them from certbot, after
// the file is written and linked, with no reload in between.
func TestCustomConfigWithoutCertificateLinesGoesThroughCertbot(t *testing.T) {
	conf := "server {\n    server_name app.example.com;\n\n    location / {\n        proxy_pass http://127.0.0.1:3000;\n        real_ip_header CF-Connecting-IP;\n    }\n}"
	p, err := plan(t, "site", siteInputs(map[string]any{"custom_config": conf}), appRunning())
	if err != nil {
		t.Fatal(err)
	}
	want := []StepKind{StepCertbotCert, StepFileWrite, StepFileSymlink, StepCertbotInstall, StepFileWrite, StepNginxTest, StepNginxReload, StepHTTPCheck}
	if got := kinds(p); !slices.Equal(got, want) {
		t.Fatalf("kinds\n got %v\nwant %v", got, want)
	}
	if c := p.Changes[3]; c.Path != siteConf || c.Domain != "app.example.com" {
		t.Fatalf("install: %+v", c)
	}
	// Applied, and certbot added its lines: the same text plans nothing,
	// nor does the file as it is now, certbot's lines included.
	m := appRunning()
	applyWrites(m, p)
	m.links[siteLink] = siteConf
	m.files[siteCert] = testCert(t, "app.example.com")
	m.files[siteConf] += "server {\n    listen 443 ssl; # managed by Certbot\n    ssl_certificate /etc/letsencrypt/live/app.example.com/fullchain.pem; # managed by Certbot\n}\n"
	for _, text := range []string{conf, m.files[siteConf]} {
		again, err := plan(t, "site", siteInputs(map[string]any{"custom_config": text}), m)
		if err != nil || len(again.Changes) != 0 {
			t.Fatalf("re-plan: %v %v", err, kinds(again))
		}
	}
}

func TestSiteFileNames(t *testing.T) {
	// A site made before short names keeps its file.
	m := siteMachine()
	legacy := sitesAvailable + "app.example.com.conf"
	vhost, _ := RenderVhost("site", SiteSettings{Domain: "app.example.com", Upstream: UpstreamPort, Port: 3000, MaxUploadMB: 10, Enabled: true}, false)
	m.files[legacy] = vhost
	m.links[sitesEnabled+"app.example.com.conf"] = legacy
	m.dir[acmeWebroot] = DirInfo{Exists: true}
	p, err := plan(t, "site", siteInputs(map[string]any{"https": false, "max_upload": float64(20), "websocket": false}), m)
	if err != nil || p.Changes[0].Path != legacy {
		t.Fatalf("legacy: %v %+v", err, p)
	}
	if meta, _ := ParseSiteMeta(p.Changes[0].Content); meta.File != "" {
		t.Fatalf("legacy file recorded: %+v", meta)
	}

	// conf.d only loads *.conf.
	m = siteMachine()
	m.noDir[sitesEnabled] = true
	p, err = plan(t, "site", siteInputs(map[string]any{"https": false, "file_name": "shop"}), m)
	if err != nil || !slices.ContainsFunc(p.Changes, func(c Change) bool { return c.Path == nginxConfD+"shop.conf" }) {
		t.Fatalf("conf.d: %v %v", err, p)
	}

	if got := defaultSiteFile("api.bridgepay.com.ng"); got != "api" {
		t.Fatalf("default %q", got)
	}
}

func TestSiteInputTypes(t *testing.T) {
	name := &Input{Name: "file_name", Type: InputFileName}
	for _, bad := range []string{"../x", "a.conf", "Api", "-a", strings.Repeat("a", 64)} {
		if _, err := name.Coerce(bad); err == nil {
			t.Errorf("file name %q accepted", bad)
		}
	}
	if v, err := name.Coerce("api-2"); err != nil || v != "api-2" {
		t.Fatalf("api-2: %v", err)
	}
	conf := &Input{Name: "custom_config", Type: InputNginxConfig}
	if _, err := conf.Coerce("server {}\x00"); err == nil {
		t.Error("NUL accepted")
	}
	if _, err := conf.Coerce(strings.Repeat("#", maxNginxConfig+1)); err == nil {
		t.Error("oversized accepted")
	}
	if got := CustomBody(managedMarker("#", "site") + siteMetaPrefix + "{}\n\nserver {}\n\n"); got != "server {}" {
		t.Fatalf("body %q", got)
	}
}

// applyWrites leaves the machine as applying p's writes would.
func applyWrites(m *webMachine, p *Plan) {
	for _, c := range p.Changes {
		if c.Kind == StepFileWrite {
			m.files[c.Path] = c.Content
		}
	}
	m.modes = map[string]fs.FileMode{renewHook: 0o755}
	m.dir[acmeWebroot] = DirInfo{Exists: true}
}

// certbot gets a site's certificate through its nginx plugin and leaves
// the file alone; certbot.install edits the file, so the file is saved
// first and undo writes it back.
func TestCertbotStepsUseTheNginxPlugin(t *testing.T) {
	m := siteMachine()
	m.files[siteConf] = "server {\n    server_name app.example.com;\n}\n"
	rec := &recorder{}
	a := &Applier{Exec: rec, Probe: m}
	if _, err := a.Apply(context.Background(), Change{Kind: StepCertbotCert, Domain: "app.example.com", Domains: []string{"app.example.com"}, Staging: true}, io.Discard); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(rec.argv[0], " "); !strings.HasPrefix(got, certbotBin+" certonly --nginx --cert-name app.example.com ") || strings.Contains(got, "webroot") {
		t.Fatalf("certonly: %s", got)
	}
	undo, err := a.Apply(context.Background(), Change{Kind: StepCertbotInstall, Domain: "app.example.com", Path: siteConf}, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(rec.argv[1], " "); got != certbotBin+" install --nginx --cert-name app.example.com --redirect --non-interactive" {
		t.Fatalf("install: %s", got)
	}
	if undo.Kind != undoFileRestore || undo.Path != siteConf || undo.Previous == nil || *undo.Previous != m.files[siteConf] {
		t.Fatalf("undo %+v", undo)
	}
	if _, err := a.Apply(context.Background(), Change{Kind: StepCertbotInstall, Domain: "app.example.com", Path: sitesAvailable + "gone"}, io.Discard); err == nil {
		t.Fatal("a missing file must fail before certbot runs")
	}
}
