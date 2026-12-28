package recipes

import (
	"context"
	"errors"
	"io"
	"slices"
	"strings"
	"testing"
)

// webMachine adds what the web primitives read.
type webMachine struct {
	*moreMachine
	links map[string]string
	dir   map[string]DirInfo
	dns   map[string][]string
	mine  []string
	ports []ListeningPort
}

func newWebMachine() *webMachine {
	return &webMachine{moreMachine: newMoreMachine(), links: map[string]string{}, dir: map[string]DirInfo{},
		dns: map[string][]string{}, mine: []string{"203.0.113.10"}}
}

func (m *webMachine) Readlink(_ context.Context, p string) (string, bool, error) {
	t, ok := m.links[p]
	return t, ok, nil
}

// ListDir lists the files and links the test put in a folder, besides the
// ones it listed itself, as the real folder would hold them.
func (m *webMachine) ListDir(ctx context.Context, p string) ([]string, error) {
	seen, _ := m.moreMachine.ListDir(ctx, p)
	out := slices.Clone(seen)
	add := func(full string) {
		name, ok := strings.CutPrefix(full, p)
		if ok && name != "" && !strings.Contains(name, "/") && !slices.Contains(out, name) {
			out = append(out, name)
		}
	}
	for f := range m.files {
		add(f)
	}
	for l := range m.links {
		add(l)
	}
	slices.Sort(out)
	return out, nil
}

func (m *webMachine) DirInfo(_ context.Context, p string) (DirInfo, error) { return m.dir[p], nil }
func (m *webMachine) LookupHost(_ context.Context, d string) ([]string, error) {
	return m.dns[d], nil
}
func (m *webMachine) PublicAddresses(context.Context) ([]string, error)  { return m.mine, nil }
func (m *webMachine) Listening(context.Context) ([]ListeningPort, error) { return m.ports, nil }

func planYAML(t *testing.T, src string, inputs map[string]any, m Prober) (*Plan, error) {
	t.Helper()
	r, err := Parse([]byte(src))
	if err != nil {
		t.Fatal(err)
	}
	return MakePlan(context.Background(), r, inputs, m)
}

const siteRecipe = `
id: site-test
title: Site
group: software
inputs:
  - name: domain
    label: Domain
    type: hostname
  - name: staging
    label: Staging
    type: bool
    default: true
  - name: owner
    label: Owner
    type: username
steps:
  - kind: dns.check
    domain: "{{ domain }}"
  - kind: dir.ensure
    path: /var/www/site
    mode: "0755"
    user: "{{ owner }}"
  - kind: file.write
    path: /etc/nginx/sites-available/site.conf
    content: |
      server { listen 80; server_name {{ domain }}; root /var/www/site; }
  - kind: file.symlink
    path: /etc/nginx/sites-enabled/site.conf
    target: /etc/nginx/sites-available/site.conf
  - kind: nginx.test
  - kind: nginx.reload
  - kind: certbot.cert
    domain: "{{ domain }}"
    webroot: /var/www/site
    staging: "{{ staging }}"
  - kind: http.check
    url: "http://{{ domain }}/"
    expect: 200
`

func TestSitePrimitivesPlan(t *testing.T) {
	m := newWebMachine()
	in := map[string]any{"domain": "shop.example.com", "owner": "alice"}
	var blocked *BlockedError
	if _, err := planYAML(t, siteRecipe, in, m); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "no DNS record") {
		t.Fatalf("no DNS record: %v", err)
	}
	m.dns["shop.example.com"] = []string{"198.51.100.1"}
	if _, err := planYAML(t, siteRecipe, in, m); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "not at this server") {
		t.Fatalf("wrong DNS record: %v", err)
	}
	m.dns["shop.example.com"] = []string{"203.0.113.10"}
	if _, err := planYAML(t, siteRecipe, in, m); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "Certbot") {
		t.Fatalf("no certbot: %v", err)
	}
	m.packages["certbot"] = true
	p, err := planYAML(t, siteRecipe, in, m)
	if err != nil {
		t.Fatal(err)
	}
	want := []StepKind{StepDirEnsure, StepFileWrite, StepFileSymlink, StepNginxTest, StepNginxReload, StepCertbotCert, StepHTTPCheck}
	if got := kinds(p); !slices.Equal(got, want) {
		t.Fatalf("kinds: %v", got)
	}
	if c := p.Changes[5]; !c.Staging || c.Domain != "shop.example.com" || p.Changes[6].URL != "http://shop.example.com/" {
		t.Fatalf("certbot/http: %+v %+v", c, p.Changes[6])
	}

	// All in place: nothing to do, and no checks or reloads either.
	m.dir["/var/www/site"] = DirInfo{Exists: true, Mode: 0o755, Owner: "alice"}
	m.files["/etc/nginx/sites-available/site.conf"] = p.Changes[1].Content
	m.links["/etc/nginx/sites-enabled/site.conf"] = "/etc/nginx/sites-available/site.conf"
	m.sums["/etc/letsencrypt/live/shop.example.com/cert.pem"] = ""
	if p, err := planYAML(t, siteRecipe, in, m); err != nil || p.State() != StateDone {
		t.Fatalf("all in place: %v %v", kinds(p), err)
	}

	m.links["/etc/nginx/sites-enabled/site.conf"] = "/somewhere/else"
	if _, err := planYAML(t, siteRecipe, in, m); !errors.As(err, &blocked) {
		t.Fatalf("a foreign link must block: %v", err)
	}
}

func TestDNSCheckBehindNAT(t *testing.T) {
	m := newWebMachine()
	m.mine = nil
	m.dns["shop.example.com"] = []string{"198.51.100.1"}
	p, err := planYAML(t, `
id: dns-test
title: DNS
group: software
inputs:
  - name: domain
    label: Domain
    type: hostname
steps:
  - kind: dns.check
    domain: "{{ domain }}"
`, map[string]any{"domain": "shop.example.com"}, m)
	if err != nil || len(p.Unchanged) != 1 || !strings.Contains(p.Unchanged[0], "NAT") {
		t.Fatalf("%+v %v", p, err)
	}
	if got := PublicOnly([]string{"10.0.0.5", "127.0.0.1", "100.64.1.1", "fe80::1", "203.0.113.10", "2001:db8::1"}); !slices.Equal(got, []string{"203.0.113.10", "2001:db8::1"}) {
		t.Errorf("public: %v", got)
	}
}

func TestPrimitivesApplyAndUndo(t *testing.T) {
	m := newWebMachine()
	rec := &recorder{status: 200}
	a := &Applier{Exec: rec, Probe: m}
	ctx := context.Background()

	undo, err := a.Apply(ctx, Change{Kind: StepFileSymlink, Path: "/etc/nginx/sites-enabled/a", Target: "/etc/nginx/sites-available/a"}, io.Discard)
	if err != nil || undo.Kind != undoSymlinkRemove || rec.argv[0][0] != "symlink" {
		t.Fatalf("symlink: %v %+v %v", err, undo, rec.argv)
	}
	undo, err = a.Apply(ctx, Change{Kind: StepDirEnsure, Path: "/var/www/a", Mode: "0755", Owner: "alice"}, io.Discard)
	if err != nil || undo.Kind != undoDirRemove {
		t.Fatalf("dir: %v %+v", err, undo)
	}
	undo, err = a.Apply(ctx, Change{Kind: StepDirEnsure, Path: "/var/www/a", Mode: "0750", Owner: "alice", FromVersion: "0700 root"}, io.Discard)
	if err != nil || undo.Kind != undoDirReset || undo.User != "root" || undo.Mode != 0o700 {
		t.Fatalf("dir reset: %v %+v", err, undo)
	}

	rec.argv = nil
	undo, err = a.Apply(ctx, Change{Kind: StepNginxReload, Unit: nginxUnit}, io.Discard)
	if err != nil || len(rec.argv) != 2 || rec.argv[0][0] != nginxBin || undo.Kind != undoServiceReload {
		t.Fatalf("nginx reload: %v %v", err, rec.argv)
	}

	rec.argv = nil
	if _, err := a.Apply(ctx, Change{Kind: StepCertbotCert, Domain: "a.example.com", Path: "/var/www/a", Staging: true}, io.Discard); err != nil ||
		!slices.Contains(rec.argv[0], "--test-cert") || !slices.Contains(rec.argv[0], "--non-interactive") {
		t.Fatalf("certbot: %v %v", err, rec.argv)
	}

	if _, err := a.Apply(ctx, Change{Kind: StepHTTPCheck, URL: "http://a.example.com/", Expect: 200}, io.Discard); err != nil {
		t.Fatal(err)
	}
	// Nginx opens 443 a moment after a reload: the check waits for it.
	rec.argv, rec.status, rec.refused = nil, 200, 1
	if _, err := a.Apply(ctx, Change{Kind: StepHTTPCheck, URL: "https://a.example.com/", Expect: 200}, io.Discard); err != nil || len(rec.argv) != 2 {
		t.Fatalf("a reload still settling must be waited for: %v %v", err, rec.argv)
	}
	rec.status = 502
	if _, err := a.Apply(ctx, Change{Kind: StepHTTPCheck, URL: "http://a.example.com/", Expect: 200}, io.Discard); err == nil || !strings.Contains(err.Error(), "502") {
		t.Fatalf("a 502 must fail the job: %v", err)
	}

	rec.argv = nil
	undo, err = a.Apply(ctx, Change{Kind: StepSysctlSet, Settings: map[string]string{"vm.swappiness": "10"}, FromSettings: map[string]string{"vm.swappiness": "60"}}, io.Discard)
	if err != nil || rec.argv[0][2] != "vm.swappiness=10" || undo.Settings["vm.swappiness"] != "60" {
		t.Fatalf("sysctl: %v %v %+v", err, rec.argv, undo)
	}
	rec.argv = nil
	if err := a.Revert(ctx, undo, io.Discard); err != nil || rec.argv[0][2] != "vm.swappiness=60" {
		t.Fatalf("sysctl undo: %v %v", err, rec.argv)
	}
	if err := a.Revert(ctx, Undo{Kind: undoSysctlRestore, Settings: map[string]string{"vm.swappiness": "1; reboot"}}, io.Discard); err == nil {
		t.Fatal("a bad sysctl value was written")
	}
}

func TestFileRemoveOnlyTakesPanelFiles(t *testing.T) {
	m := newWebMachine()
	src := `
id: rm-test
title: Remove
group: software
steps:
  - kind: file.remove
    path: /etc/sysctl.d/99-x.conf
`
	m.files["/etc/sysctl.d/99-x.conf"] = "vm.swappiness = 1\n"
	var blocked *BlockedError
	if _, err := planYAML(t, src, nil, m); !errors.As(err, &blocked) {
		t.Fatalf("someone else's file must block: %v", err)
	}
	m.files["/etc/sysctl.d/99-x.conf"] = managedMarker("#", "x") + "vm.swappiness = 1\n"
	p, err := planYAML(t, src, nil, m)
	if err != nil || len(p.Changes) != 1 || p.Changes[0].Kind != StepFileRemove {
		t.Fatalf("%+v %v", p, err)
	}
	undo, err := (&Applier{Exec: &recorder{}, Probe: m}).Apply(context.Background(), p.Changes[0], io.Discard)
	if err != nil || undo.Kind != undoFileRestore || *undo.Previous != m.files["/etc/sysctl.d/99-x.conf"] {
		t.Fatalf("%v %+v", err, undo)
	}
}

func TestSysctlPlan(t *testing.T) {
	m := newWebMachine()
	m.files["/proc/sys/vm/swappiness"] = "60\n"
	m.files["/proc/sys/net/ipv4/ip_local_port_range"] = "32768\t60999\n"
	src := `
id: tune
title: Tune
group: base
inputs:
  - name: swappiness
    label: Swappiness
    type: integer
    default: 10
    min: 0
    max: 100
steps:
  - kind: sysctl.set
    settings:
      vm.swappiness: "{{ swappiness }}"
      net.ipv4.ip_local_port_range: "32768 60999"
`
	p, err := planYAML(t, src, nil, m)
	if err != nil {
		t.Fatal(err)
	}
	if got := kinds(p); !slices.Equal(got, []StepKind{StepFileWrite, StepSysctlSet}) || p.Changes[0].Path != "/etc/sysctl.d/60-panel-tune.conf" {
		t.Fatalf("%v %+v", got, p.Changes)
	}
	if s := p.Changes[1].Settings; len(s) != 1 || s["vm.swappiness"] != "10" || p.Changes[1].FromSettings["vm.swappiness"] != "60" {
		t.Fatalf("only the changed setting: %+v", p.Changes[1])
	}
	for _, bad := range []string{"vm.swappiness: \"1; reboot\"", "\"../x\": \"1\""} {
		if _, err := Parse([]byte(strings.Replace(src, `vm.swappiness: "{{ swappiness }}"`, bad, 1))); err == nil {
			t.Errorf("%s was accepted", bad)
		}
	}
}

func TestPrimitivePathsAreFenced(t *testing.T) {
	for _, step := range []string{
		"kind: file.symlink\n    path: /etc/passwd\n    target: /etc/nginx/sites-available/a",
		"kind: file.symlink\n    path: /etc/nginx/sites-enabled/a\n    target: /etc/shadow",
		"kind: dir.ensure\n    path: /etc/x\n    mode: \"0755\"",
		"kind: dir.ensure\n    path: /var/www/../../etc\n    mode: \"0755\"",
		"kind: file.remove\n    path: /etc/passwd",
		"kind: http.check\n    url: \"file:///etc/shadow\"\n    expect: 200",
	} {
		if _, err := Parse([]byte("id: fence\ntitle: F\ngroup: base\nsteps:\n  - " + step + "\n")); err == nil {
			t.Errorf("accepted:\n%s", step)
		}
	}
}
