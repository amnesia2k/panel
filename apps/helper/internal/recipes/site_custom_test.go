package recipes

import (
	"context"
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
	want := []StepKind{StepFileWrite, StepDirEnsure, StepFileWrite, StepFileSymlink, StepNginxTest, StepNginxReload,
		StepCertbotCert, StepFileWrite, StepFileWrite, StepNginxTest, StepNginxReload, StepHTTPCheck}
	if got := kinds(p); !slices.Equal(got, want) {
		t.Fatalf("kinds\n got %v\nwant %v", got, want)
	}
	first, final := p.Changes[2], p.Changes[7]
	if strings.Contains(first.Content, "CF-Connecting-IP") || strings.Contains(first.Content, "listen 443") {
		t.Fatalf("the challenge vhost comes first, built by the panel:\n%s", first.Content)
	}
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
	if len(p.Warnings) != 2 || !strings.Contains(p.Warnings[0], "acme-challenge") || !strings.Contains(p.Warnings[1], "app.example.com") {
		t.Fatalf("warnings %v", p.Warnings)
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
