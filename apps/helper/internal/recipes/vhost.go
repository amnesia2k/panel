package recipes

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
)

// Where a site sends its visitors.
const (
	UpstreamPort    = "port"    // an app on this server, on 127.0.0.1:<port>
	UpstreamAddress = "address" // another machine, host:port
	UpstreamFolder  = "folder"  // static files in /var/www/<domain>
	// UpstreamPanel is the panel itself (Settings › Panel address): its
	// base path only, to its own HTTPS listener on 127.0.0.1.
	UpstreamPanel = "panel"
)

// Paths of the site steps.
const (
	sitesAvailable = "/etc/nginx/sites-available/"
	sitesEnabled   = "/etc/nginx/sites-enabled/"
	nginxConfD     = "/etc/nginx/conf.d/"
	// acmeWebroot is the challenge folder certificates got before the panel
	// used certbot's nginx plugin; certbot still renews those through it.
	acmeWebroot = "/var/www/_letsencrypt"
	// letsencryptRenewal holds certbot's renewal settings, one file per
	// certificate.
	letsencryptRenewal = "/etc/letsencrypt/renewal/"
	// siteMapsFile held the WebSocket header map of sites made before the
	// simple template; vhosts made then still use it, so it is kept and
	// never counted as another site.
	siteMapsFile = nginxConfD + "panel-maps.conf"
	// renewHook reloads Nginx after certbot renews any certificate, so a
	// renewed certificate is actually served.
	renewHook = "/etc/letsencrypt/renewal-hooks/deploy/panel-reload-nginx"
	// siteAuthDir holds the password files of protected sites.
	siteAuthDir = "/etc/nginx/panel-auth/"
	webRoot     = "/var/www/"
	// siteMetaPrefix starts the line in a managed vhost that records the
	// form it was made from: the vhost itself is the site's record, so the
	// Sites list can never disagree with what Nginx serves.
	siteMetaPrefix = "# panel-site: "
)

// SiteSettings are a site's form values, as stored in its vhost.
type SiteSettings struct {
	Domain      string `json:"domain"`
	WWW         bool   `json:"www"`
	Upstream    string `json:"upstream"`
	Port        int    `json:"port,omitempty"`
	Address     string `json:"address,omitempty"`
	HTTPS       bool   `json:"https"`
	WebSocket   bool   `json:"websocket"`
	MaxUploadMB int    `json:"maxUploadMb"`
	Enabled     bool   `json:"enabled"`
	Staging     bool   `json:"staging,omitempty"`
	// Compress is omitted when off, so sites made before it existed keep
	// the same settings line and show no change.
	Compress bool `json:"compress,omitempty"`
	// Aliases are more domains that send visitors to Domain, on the same
	// certificate.
	Aliases []string `json:"aliases,omitempty"`
	// AuthUser, when set, is the one login that protects the site (Nginx
	// basic auth). Its password hash is in AuthFile, never here.
	AuthUser string `json:"authUser,omitempty"`
	// BasePath is the panel's base path, for the panel's own site.
	BasePath string `json:"basePath,omitempty"`
	// File is the vhost's file name when it isn't <domain>.conf ("api"):
	// sites made before short names, and the panel's own, have none.
	File string `json:"file,omitempty"`
	// Source fingerprints the server blocks the panel wrote for an HTTPS
	// site, before certbot added its lines: the same Source means the
	// file is still the one the form makes.
	Source string `json:"source,omitempty"`
	// Custom marks a vhost whose server blocks the person wrote (the last
	// step of the site form): the panel never rebuilds it from the form
	// unless asked to.
	Custom bool `json:"custom,omitempty"`
}

// Names are the host names the site answers to, the canonical one first.
func (s SiteSettings) Names() []string {
	names := []string{s.Domain}
	if s.WWW {
		names = append(names, "www."+s.Domain)
	}
	return append(names, s.Aliases...)
}

// AuthFile is where a protected site's login and password hash live.
func (s SiteSettings) AuthFile() string { return siteAuthDir + s.Domain + ".htpasswd" }

// Root is a static site's folder.
func (s SiteSettings) Root() string { return webRoot + s.Domain }

// ParseSiteMeta reads the settings line of a managed vhost.
func ParseSiteMeta(content string) (SiteSettings, bool) {
	for _, line := range strings.SplitN(content, "\n", 4) {
		if rest, ok := strings.CutPrefix(line, siteMetaPrefix); ok {
			var s SiteSettings
			if json.Unmarshal([]byte(rest), &s) == nil && s.Domain != "" {
				return s, true
			}
		}
	}
	return SiteSettings{}, false
}

// siteHeader is the first two lines of every managed vhost: the marker and
// the settings line the Sites page reads the site back from.
func siteHeader(recipeID string, s SiteSettings) (string, error) {
	meta, err := json.Marshal(s)
	if err != nil {
		return "", err
	}
	return managedMarker("#", recipeID) + siteMetaPrefix + string(meta) + "\n", nil
}

// RenderVhost is the site's Nginx configuration, as the panel writes it.
//
// A site is written the way people write one by hand before running
// certbot: one server block with the name and what it serves. Certbot's
// nginx plugin then adds the HTTPS lines and the port 80 redirect itself
// (the certbot.install step), so the file ends up exactly like a site set
// up by hand and anyone who knows Nginx can read it. The settings line's
// Source fingerprints the body the panel wrote, so planning again can tell
// "certbot added its lines" from "the form changed".
//
// The panel's own site is the exception: it must never be served over
// plain HTTP, not even for the seconds before certbot edits the file, so
// it is written with its HTTPS lines already in, once the certificate
// exists.
//
// webrootRenewal is for a certificate certbot renews through the old
// challenge folder (sites made before certbot's nginx plugin was used):
// the folder stays served, or the next renewal would fail.
func RenderVhost(recipeID string, s SiteSettings, webrootRenewal bool) (string, error) {
	var body string
	if s.Upstream == UpstreamPanel {
		body = renderPanelBody(s, webrootRenewal)
	} else {
		body = renderSiteBody(s, webrootRenewal)
		if s.HTTPS {
			s.Source = bodySource(body)
		}
	}
	header, err := siteHeader(recipeID, s)
	if err != nil {
		return "", err
	}
	return header + "\n" + body, nil
}

// bodySource fingerprints the server blocks the panel wrote, for the
// settings line: 16 hex digits are plenty to tell two versions apart.
func bodySource(body string) string {
	sum := sha256.Sum256([]byte(body))
	return hex.EncodeToString(sum[:8])
}

// renderSiteBody is a site's one server block, before certbot.
//
// listen 80 and [::]:80 are written although port 80 is Nginx's default:
// without an explicit [::]:80 the site never answers over IPv6, and once
// one listen is written the default is gone, so both are. certbot moves
// them to the redirect block it adds.
func renderSiteBody(s SiteSettings, webrootRenewal bool) string {
	var b strings.Builder
	b.WriteString("server {\n    listen 80;\n    listen [::]:80;\n")
	fmt.Fprintf(&b, "    server_name %s;\n\n", strings.Join(s.Names(), " "))
	writeLogs(&b, s)
	if s.MaxUploadMB != nginxDefaultUploadMB {
		fmt.Fprintf(&b, "    client_max_body_size %dm;\n\n", s.MaxUploadMB)
	}
	if s.AuthUser != "" {
		fmt.Fprintf(&b, "    auth_basic \"%s\";\n    auth_basic_user_file %s;\n\n", s.Domain, s.AuthFile())
	}
	if s.Compress {
		writeGzip(&b)
	}
	if len(s.Names()) > 1 {
		// www and the extra domains send visitors to the main one, over
		// whichever scheme they came in on.
		fmt.Fprintf(&b, "    if ($host != %s) {\n        return 301 $scheme://%s$request_uri;\n    }\n\n", s.Domain, s.Domain)
	}
	if webrootRenewal {
		writeACME(&b, s.AuthUser != "")
	}
	if s.Upstream == UpstreamFolder {
		fmt.Fprintf(&b, "    root %s;\n    index index.html;\n\n    location / {\n        try_files $uri $uri/ =404;\n    }\n}\n", s.Root())
		return b.String()
	}
	target := fmt.Sprintf("127.0.0.1:%d", s.Port)
	if s.Upstream == UpstreamAddress {
		target = s.Address
	}
	// The headers most guides (and certbot's users) write by hand. Upgrade
	// and Connection pass WebSockets through; X-Forwarded-Proto tells the
	// app the visitor came over HTTPS once certbot adds it.
	b.WriteString("    location / {\n")
	fmt.Fprintf(&b, "        proxy_pass http://%s;\n", target)
	b.WriteString("        proxy_http_version 1.1;\n")
	b.WriteString("        proxy_set_header Upgrade $http_upgrade;\n")
	b.WriteString("        proxy_set_header Connection 'upgrade';\n")
	b.WriteString("        proxy_set_header Host $host;\n")
	b.WriteString("        proxy_set_header X-Real-IP $remote_addr;\n")
	b.WriteString("        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\n")
	b.WriteString("        proxy_set_header X-Forwarded-Proto $scheme;\n")
	b.WriteString("        proxy_cache_bypass $http_upgrade;\n")
	if s.WebSocket {
		// A quiet WebSocket would otherwise be cut after a minute.
		b.WriteString("        proxy_read_timeout 1h;\n")
	}
	b.WriteString("    }\n}\n")
	return b.String()
}

// nginxDefaultUploadMB is Nginx's own client_max_body_size: no line is
// needed for it.
const nginxDefaultUploadMB = 1

// writeLogs gives the site its own log files: the panel's Sites › Logs
// tab reads them (logrotate's nginx rule already rotates them).
func writeLogs(b *strings.Builder, s SiteSettings) {
	b.WriteString("    # Panel's Sites › Logs reads these two files.\n")
	fmt.Fprintf(b, "    access_log %s;\n    error_log %s;\n\n", SiteAccessLog(s.Domain), SiteErrorLog(s.Domain))
}

// renderPanelBody is the panel's own site, HTTPS included: it forwards the
// panel's base path to its own HTTPS listener and answers 404 everywhere
// else, so the random path keeps scanners guessing as it does on the
// panel's port. X-Forwarded-For is set, not appended: the API trusts this
// loopback hop (server.trust_proxy's default) and takes the client's
// address from it. Port 80 only redirects, from a location so certbot's
// own challenge location still wins at renewal.
func renderPanelBody(s SiteSettings, webrootRenewal bool) string {
	var b strings.Builder
	fmt.Fprintf(&b, "server {\n    server_name %s;\n\n", s.Domain)
	fmt.Fprintf(&b, "    client_max_body_size %dm;\n\n", s.MaxUploadMB)
	writeLogs(&b, s)
	fmt.Fprintf(&b, "    location = %s {\n        return 301 %s/;\n    }\n\n", s.BasePath, s.BasePath)
	fmt.Fprintf(&b, "    location ^~ %s/ {\n", s.BasePath)
	// The panel's certificate is self-signed for its address; this hop
	// never leaves the machine.
	fmt.Fprintf(&b, "        proxy_pass https://127.0.0.1:%d;\n", s.Port)
	b.WriteString("        proxy_ssl_verify off;\n")
	b.WriteString("        proxy_http_version 1.1;\n")
	// The live socket (dashboard, job output) is a WebSocket.
	b.WriteString("        proxy_set_header Upgrade $http_upgrade;\n")
	b.WriteString("        proxy_set_header Connection 'upgrade';\n")
	b.WriteString("        proxy_set_header Host $host;\n")
	b.WriteString("        proxy_set_header X-Real-IP $remote_addr;\n")
	b.WriteString("        proxy_set_header X-Forwarded-For $remote_addr;\n")
	b.WriteString("        proxy_set_header X-Forwarded-Proto https;\n")
	b.WriteString("        proxy_set_header X-Forwarded-Host $host;\n")
	b.WriteString("        proxy_read_timeout 1h;\n")
	// Job output and logs stream as they come.
	b.WriteString("        proxy_buffering off;\n")
	b.WriteString("    }\n\n")
	b.WriteString("    location / {\n        return 404;\n    }\n\n")
	live := letsencryptLive + s.Domain
	b.WriteString("    listen 443 ssl;\n    listen [::]:443 ssl;\n")
	fmt.Fprintf(&b, "    ssl_certificate %s/fullchain.pem;\n    ssl_certificate_key %s/privkey.pem;\n", live, live)
	// Nginx before 1.23.4 (Debian 12's) still offers TLS 1.0 and 1.1.
	b.WriteString("    ssl_protocols TLSv1.2 TLSv1.3;\n}\n\n")
	fmt.Fprintf(&b, "server {\n    listen 80;\n    listen [::]:80;\n    server_name %s;\n\n", s.Domain)
	if webrootRenewal {
		writeACME(&b, false)
	}
	b.WriteString("    location / {\n        return 301 https://$host$request_uri;\n    }\n}\n")
	return b.String()
}

// writeACME serves the old challenge folder, for certificates certbot
// still renews through it; on a protected site without a login, or the
// certificate could never be renewed.
func writeACME(b *strings.Builder, auth bool) {
	fmt.Fprintf(b, "    location ^~ /.well-known/acme-challenge/ {\n        root %s;\n        default_type text/plain;\n", acmeWebroot)
	if auth {
		b.WriteString("        auth_basic off;\n")
	}
	b.WriteString("    }\n\n")
}

// HasCertificate is whether a vhost already serves the domain's
// certificate (certbot's lines, or the person's own): then certbot has
// nothing to add.
func HasCertificate(content, domain string) bool {
	return strings.Contains(content, letsencryptLive+domain+"/fullchain.pem")
}

// writeGzip compresses text answers. text/html is always compressed once
// gzip is on (listing it makes nginx -t warn). Small answers aren't worth
// it, and "proxied any" compresses the app's answers too.
func writeGzip(b *strings.Builder) {
	b.WriteString("    gzip on;\n    gzip_vary on;\n    gzip_proxied any;\n    gzip_comp_level 5;\n    gzip_min_length 1024;\n")
	b.WriteString("    gzip_types text/plain text/css text/javascript application/javascript application/json application/xml image/svg+xml;\n\n")
}

// SiteAccessLog and SiteErrorLog are where a site's Nginx logs go.
func SiteAccessLog(domain string) string { return "/var/log/nginx/" + domain + ".access.log" }

// SiteErrorLog is the site's Nginx error log.
func SiteErrorLog(domain string) string { return "/var/log/nginx/" + domain + ".error.log" }
