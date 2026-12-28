package recipes

import (
	"context"
	"errors"
	"path"
	"slices"
	"strings"
	"testing"
)

// panelMachine is siteMachine with the panel's base path known.
type panelMachine struct {
	*webMachine
	base string
}

func (m panelMachine) PanelBasePath() string { return m.base }

// ListDir lists the fake files directly in dir, so ListSites finds them.
func (m panelMachine) ListDir(_ context.Context, dir string) ([]string, error) {
	var out []string
	for f := range m.files {
		if path.Dir(f)+"/" == dir {
			out = append(out, path.Base(f))
		}
	}
	return out, nil
}

func newPanelMachine() panelMachine {
	m := siteMachine()
	m.dns["panel.example.com"] = []string{"203.0.113.10"}
	return panelMachine{webMachine: m, base: "/p-7f3a9c"}
}

func TestPanelDomainForwardsOnlyTheBasePathOverHTTPS(t *testing.T) {
	m := newPanelMachine()
	p, err := plan(t, "panel-domain", map[string]any{"domain": "panel.example.com"}, m)
	if err != nil {
		t.Fatal(err)
	}
	// The certificate first, then the vhost with its HTTPS lines already
	// in: the panel is never served over plain HTTP, and certbot never
	// edits its file.
	want := []StepKind{StepCertbotCert, StepFileWrite, StepFileSymlink, StepFileWrite, StepNginxTest, StepNginxReload, StepHTTPCheck}
	if got := kinds(p); !slices.Equal(got, want) {
		t.Fatalf("kinds\n got %v\nwant %v", got, want)
	}
	final := p.Changes[1].Content
	if p.Changes[1].Path != sitesAvailable+"panel" {
		t.Fatalf("path %s", p.Changes[1].Path)
	}
	for _, want := range []string{
		"listen 443 ssl", "location ^~ /p-7f3a9c/ {", "proxy_pass https://127.0.0.1:8443;", "proxy_ssl_verify off;",
		"proxy_set_header X-Forwarded-For $remote_addr;", "proxy_set_header Connection 'upgrade';", "location = /p-7f3a9c {",
		"ssl_certificate /etc/letsencrypt/live/panel.example.com/fullchain.pem;",
		"location / {\n        return 301 https://$host$request_uri;",
	} {
		if !strings.Contains(final, want) {
			t.Errorf("final vhost lacks %q:\n%s", want, final)
		}
	}
	// Port 80 only redirects: the base path is only in the HTTPS block.
	http := final[strings.LastIndex(final, "server {"):]
	if strings.Contains(http, "proxy_pass") || !strings.Contains(http, "listen 80;") {
		t.Fatalf("port 80 block:\n%s", http)
	}
	meta, ok := ParseSiteMeta(final)
	if !ok || meta.Upstream != UpstreamPanel || meta.BasePath != "/p-7f3a9c" || meta.Port != 8443 || !meta.HTTPS {
		t.Fatalf("meta %+v", meta)
	}
	check := p.Changes[len(p.Changes)-1]
	if check.Kind != StepHTTPCheck || check.URL != "https://panel.example.com/p-7f3a9c/api/v1/liveness" || check.Expect != 200 {
		t.Fatalf("check %+v", check)
	}
	// The panel's own port isn't touched: no firewall or config change.
	for _, c := range p.Changes {
		if strings.HasPrefix(c.Path, "/etc/panel") || c.Kind == StepFirewallAllow {
			t.Errorf("changed %s %s", c.Kind, c.Path)
		}
	}
}

func TestPanelDomainChecksDNSAndOneDomainAtATime(t *testing.T) {
	m := newPanelMachine()
	m.dns["panel.example.com"] = []string{"198.51.100.1"}
	var blocked *BlockedError
	if _, err := plan(t, "panel-domain", map[string]any{"domain": "panel.example.com"}, m); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "not at this server") {
		t.Fatalf("wrong DNS: %v", err)
	}

	m = newPanelMachine()
	other, err := RenderVhost("panel-domain", SiteSettings{Domain: "old.example.com", Upstream: UpstreamPanel, Port: 8443, BasePath: "/p-7f3a9c", HTTPS: true, Enabled: true, MaxUploadMB: 16}, true)
	if err != nil {
		t.Fatal(err)
	}
	m.files[sitesAvailable+"old.example.com.conf"] = other
	m.files[sitesEnabled+"old.example.com.conf"] = other
	if _, err := plan(t, "panel-domain", map[string]any{"domain": "panel.example.com"}, m); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "already on old.example.com") {
		t.Fatalf("second domain: %v", err)
	}
}

func TestPanelDomainNeedsTheBasePath(t *testing.T) {
	m := newPanelMachine()
	m.base = ""
	var blocked *BlockedError
	if _, err := plan(t, "panel-domain", map[string]any{"domain": "panel.example.com"}, m); !errors.As(err, &blocked) {
		t.Fatalf("err %v", err)
	}
}

// The panel's own site gets the same last-step editor as any site: a
// header a CDN like Cloudflare needs is written as it is, once the
// certificate exists.
func TestPanelDomainKeepsAnEditedConfiguration(t *testing.T) {
	m := newPanelMachine()
	custom := "server {\n    listen 80;\n    server_name panel.example.com;\n    location ^~ /.well-known/acme-challenge/ { root /var/www/_letsencrypt; }\n" +
		"    location / { return 301 https://panel.example.com$request_uri; }\n}\n" +
		"server {\n    listen 443 ssl;\n    server_name panel.example.com;\n    real_ip_header CF-Connecting-IP;\n}\n"
	p, err := plan(t, "panel-domain", map[string]any{"domain": "panel.example.com", "file_name": "cp", "custom_config": custom}, m)
	if err != nil {
		t.Fatal(err)
	}
	var writes []string
	for _, c := range p.Changes {
		if c.Path == sitesAvailable+"cp" {
			writes = append(writes, c.Content)
		}
		if c.Kind == StepCertbotInstall {
			t.Fatal("certbot never edits the panel's file")
		}
	}
	if len(writes) != 1 || !strings.Contains(writes[0], "real_ip_header CF-Connecting-IP;") {
		t.Fatalf("writes of /etc/nginx/sites-available/cp: %q", writes)
	}
	if meta, ok := ParseSiteMeta(writes[0]); !ok || meta.Upstream != UpstreamPanel || !meta.Custom || meta.File != "cp" {
		t.Fatalf("settings line: %+v %v", meta, ok)
	}
}
