package recipes

import (
	"errors"
	"fmt"
	"path"
	"regexp"
	"strings"
	"unicode/utf8"
)

// A site's file name and its hand-edited configuration.
//
// People who ran Nginx before the panel name a site's file after what it
// is ("api", "shop"), not after its whole domain, and add lines the form
// has no field for (headers a CDN like Cloudflare wants, a rate limit). So
// a new site's file is named like that, and the last step of the site form
// shows the configuration the panel would write, for the person to change
// before it is applied.
const (
	// InputFileName is a site's Nginx file name, without a folder or
	// .conf. Empty means "the domain's first label".
	InputFileName InputType = "filename"
	// InputNginxConfig is a whole Nginx server configuration typed by an
	// admin, written as the site's vhost. Admins already run root's
	// commands through sudo; what keeps a bad file from taking sites down
	// is nginx -t before the reload and the check at the end, which undo
	// the job when either fails. Empty means "build it from the form".
	InputNginxConfig InputType = "nginxconf"
)

// maxNginxConfig bounds a hand-edited vhost: the panel's own are under
// 4 KiB, and a site with every location spelled out stays far below this.
const maxNginxConfig = 64 << 10

// fileNamePattern is a site file name: what Nginx admins write by hand,
// with no dots, so it can never be ".." or end in a suffix that matters.
var fileNamePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,62}$`)

func init() {
	optionalWhenEmpty = append(optionalWhenEmpty, InputFileName, InputNginxConfig)
}

// coerceSite validates the site inputs; ok is false for other types.
func (in *Input) coerceSite(raw any) (any, bool, error) {
	switch in.Type {
	case InputFileName:
		s, err := asString(raw)
		if err != nil || s == "" {
			return s, true, err
		}
		if !fileNamePattern.MatchString(s) {
			return nil, true, errors.New("must be up to 63 lower-case letters, digits and dashes, like api or shop")
		}
		return s, true, nil
	case InputNginxConfig:
		s, err := asString(raw)
		if err != nil || s == "" {
			return s, true, err
		}
		if len(s) > maxNginxConfig {
			return nil, true, fmt.Errorf("must be at most %d KiB", maxNginxConfig>>10)
		}
		if !utf8.ValidString(s) || strings.ContainsRune(s, 0) {
			return nil, true, errors.New("must be plain text")
		}
		return s, true, nil
	}
	return nil, false, nil
}

// defaultSiteFile names a new site's file after the domain's first label:
// api.example.com is "api", example.com is "example".
func defaultSiteFile(domain string) string {
	label, _, _ := strings.Cut(domain, ".")
	if !fileNamePattern.MatchString(label) {
		return ""
	}
	return label
}

// CustomBody is the person's part of a hand-edited vhost: the file without
// the panel's marker and settings lines, which are always the panel's own.
func CustomBody(content string) string {
	lines := strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n")
	start := 0
	for start < len(lines) {
		line := lines[start]
		if strings.Contains(line, "Managed by Panel (recipe ") || strings.HasPrefix(line, siteMetaPrefix) {
			start++
			continue
		}
		break
	}
	// The blank line that follows the settings line belongs to the header.
	if start > 0 && start < len(lines) && strings.TrimSpace(lines[start]) == "" {
		start++
	}
	return strings.TrimRight(strings.Join(lines[start:], "\n"), "\n \t")
}

// RenderCustomVhost is a hand-edited site's vhost: the panel's header,
// whose settings line keeps it on the Sites page, then the person's text.
func RenderCustomVhost(recipeID string, s SiteSettings, body string) (string, error) {
	body = CustomBody(body)
	if s.HTTPS && s.Upstream != UpstreamPanel {
		// As for a form-made site: certbot will add its lines to this text.
		s.Source = bodySource(body)
	}
	header, err := siteHeader(recipeID, s)
	if err != nil {
		return "", err
	}
	return header + "\n" + body + "\n", nil
}

// customWarnings are what a hand-edited vhost probably got wrong, without
// refusing it: the person may know better.
func customWarnings(s SiteSettings, body string, webrootRenewal bool) []string {
	var warnings []string
	if s.HTTPS && webrootRenewal && !strings.Contains(body, "/.well-known/acme-challenge/") {
		warnings = append(warnings, "The configuration has no location for /.well-known/acme-challenge/. "+
			"This certificate is renewed through that folder, so the next renewal would fail. Keep the block the panel wrote.")
	}
	if s.Upstream == UpstreamPanel && !strings.Contains(body, "listen 443 ssl") {
		warnings = append(warnings, "The configuration has no \"listen 443 ssl\", so the panel would be served over plain HTTP, "+
			"passwords included. Keep the HTTPS lines the panel wrote.")
	}
	names := ServerNames(body)
	found := false
	for _, n := range names {
		if n == s.Domain {
			found = true
			break
		}
	}
	if !found {
		warnings = append(warnings, "No server_name in the configuration is "+s.Domain+
			", so Nginx won't send this site's visitors to it, and the check at the end of the job would fail and undo it.")
	}
	return warnings
}

// siteFileFor is where a site's vhost lives. A site the panel already made
// keeps its file, whatever it is called; a new one gets the name from the
// form, or <domain>.conf when there is none (the panel's own site, and
// every site made before short names).
func (pl *planner) siteFileFor(domain, name string) (siteLayout, bool, error) {
	debian, err := pl.probe.DirExists(pl.ctx, sitesEnabled)
	if err != nil {
		return siteLayout{}, false, err
	}
	dir := nginxConfD
	if debian {
		dir = sitesAvailable
	}
	files, err := pl.probe.ListDir(pl.ctx, dir)
	if err != nil {
		return siteLayout{}, false, err
	}
	for _, f := range files {
		full := dir + f
		if full == siteMapsFile || (!debian && !strings.HasSuffix(f, ".conf")) {
			continue
		}
		content, _, exists, err := pl.probe.ReadFile(pl.ctx, full)
		if err != nil || !exists {
			continue
		}
		if meta, ok := ParseSiteMeta(string(content)); ok && meta.Domain == domain {
			return layoutOf(debian, full), true, nil
		}
	}
	if name == "" {
		name = domain
		if !debian {
			return siteLayout{file: nginxConfD + name + ".conf"}, false, nil
		}
		return siteLayout{file: sitesAvailable + name + ".conf", link: sitesEnabled + name + ".conf"}, false, nil
	}
	if debian {
		return siteLayout{file: sitesAvailable + name, link: sitesEnabled + name}, false, nil
	}
	return siteLayout{file: nginxConfD + name + ".conf"}, false, nil
}

// layoutOf is the layout of an existing vhost file.
func layoutOf(debian bool, full string) siteLayout {
	if !debian {
		return siteLayout{file: full}
	}
	return siteLayout{file: full, link: sitesEnabled + path.Base(full)}
}

// siteFileName is the File a site records: its file's name in
// sites-available, or "" for the old <domain>.conf names.
func siteFileName(s SiteSettings, layout siteLayout) string {
	base := strings.TrimSuffix(path.Base(layout.file), ".conf")
	if base == s.Domain {
		return ""
	}
	return base
}
