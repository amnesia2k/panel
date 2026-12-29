package recipes

import (
	"context"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// Nginx layouts, as sites.list reports them.
const (
	LayoutSitesEnabled = "sites-enabled"
	LayoutConfD        = "conf.d"
	LayoutMissing      = "missing"
)

// SiteFile is one Nginx configuration file on the Sites page.
type SiteFile struct {
	File    string
	Names   []string
	Enabled bool
	// Settings is set for a site the panel made.
	Settings    *SiteSettings
	Certificate *Certificate
	// ProxyPort is the local port an unmanaged site forwards to, 0 if none,
	// to fill the form when the panel takes it over.
	ProxyPort int
	// Config is a managed vhost without the panel's header lines, to edit
	// in the site form's last step (as the person wrote it, when Custom).
	Config string
	// Roots are the folders it serves files from (root and alias lines),
	// and Ports every local port it forwards to, managed or not: the file
	// explorer's info panel names the site that uses a path from them.
	Roots []string
	Ports []int
}

// proxyPortPattern finds a proxy_pass to this server's own port, on its
// own line or after a brace (location /api { proxy_pass ...; }).
var proxyPortPattern = regexp.MustCompile(`(?m)(?:^|[{;])\s*proxy_pass\s+https?://(?:127\.0\.0\.1|localhost|\[::1\]):(\d{1,5})[/;]`)

// ProxyPort is the first local port a configuration forwards to, 0 if none.
func ProxyPort(conf string) int {
	ports := ProxyPorts(conf)
	if len(ports) == 0 {
		return 0
	}
	return ports[0]
}

// ProxyPorts are the local ports a configuration forwards to, in order,
// each once.
func ProxyPorts(conf string) []int {
	var out []int
	for _, m := range proxyPortPattern.FindAllStringSubmatch(conf, -1) {
		n, err := strconv.Atoi(m[1])
		if err == nil && n >= 1 && n <= 65535 && !slices.Contains(out, n) {
			out = append(out, n)
		}
	}
	return out
}

// rootPattern finds root and alias directives with a literal absolute path.
var rootPattern = regexp.MustCompile(`(?:^|[{;])\s*(?:root|alias)\s+"?(/[^\s;"]*)"?\s*;`)

// SiteRoots are the folders a configuration serves files from, each once.
// A path built from a variable ($host) can't be known without a request,
// and certbot's shared challenge folder isn't any one site's, so neither
// is listed.
func SiteRoots(conf string) []string {
	var out []string
	for _, line := range strings.Split(conf, "\n") {
		line, _, _ = strings.Cut(line, "#")
		for _, m := range rootPattern.FindAllStringSubmatch(line, -1) {
			if strings.Contains(m[1], "$") {
				continue
			}
			dir := path.Clean(m[1])
			if dir != acmeWebroot && dir != "/" && !slices.Contains(out, dir) {
				out = append(out, dir)
			}
		}
	}
	return out
}

// ListSites reads every site configuration: the panel's, with their form,
// and the others read-only, so the person sees everything Nginx serves.
func ListSites(ctx context.Context, probe Prober) (string, []SiteFile, error) {
	installed, err := probe.InstalledPackages(ctx)
	if err != nil {
		return "", nil, err
	}
	if !installed["nginx"] {
		return LayoutMissing, nil, nil
	}
	debian, err := probe.DirExists(ctx, sitesEnabled)
	if err != nil {
		return "", nil, err
	}
	var files []SiteFile
	if debian {
		enabled := map[string]bool{}
		links, err := probe.ListDir(ctx, sitesEnabled)
		if err != nil {
			return "", nil, err
		}
		for _, l := range links {
			target, isLink, err := probe.Readlink(ctx, sitesEnabled+l)
			if err != nil {
				continue
			}
			if isLink && target != "" {
				if !path.IsAbs(target) {
					target = path.Join(sitesEnabled, target)
				}
				enabled[target] = true
				continue
			}
			// A plain file in sites-enabled is loaded as it is.
			files = appendSite(ctx, probe, files, sitesEnabled, sitesEnabled+l, true)
		}
		available, err := probe.ListDir(ctx, sitesAvailable)
		if err != nil {
			return "", nil, err
		}
		for _, f := range available {
			files = appendSite(ctx, probe, files, sitesAvailable, sitesAvailable+f, enabled[sitesAvailable+f])
		}
	}
	confd, err := probe.ListDir(ctx, nginxConfD)
	if err != nil {
		return "", nil, err
	}
	for _, f := range confd {
		if strings.HasSuffix(f, ".conf") && nginxConfD+f != siteMapsFile {
			files = appendSite(ctx, probe, files, nginxConfD, nginxConfD+f, true)
		}
	}
	layout := LayoutConfD
	if debian {
		layout = LayoutSitesEnabled
	}
	return layout, files, nil
}

// appendSite adds one file if it defines a server, with its certificate
// when the panel made it.
func appendSite(ctx context.Context, probe Prober, files []SiteFile, dir, full string, enabled bool) []SiteFile {
	content, ok := readConf(ctx, probe, dir, full)
	if !ok {
		return files
	}
	names := ServerNames(content)
	meta, managed := ParseSiteMeta(content)
	if !managed && len(names) == 0 && !strings.Contains(content, "server") {
		return files
	}
	f := SiteFile{File: full, Names: slices.Compact(names), Enabled: enabled, Roots: SiteRoots(content), Ports: ProxyPorts(content)}
	if names == nil {
		f.Names = []string{}
	}
	if !managed {
		f.ProxyPort = ProxyPort(content)
	}
	if managed {
		f.Settings = &meta
		f.Config = CustomBody(content)
		if cert, err := ReadCertificate(ctx, probe, meta.Domain); err == nil && cert.Exists {
			f.Certificate = &cert
		}
	}
	return append(files, f)
}
