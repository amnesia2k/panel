package recipes

import (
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
	// acmeWebroot answers Let's Encrypt's HTTP challenge for every site, so
	// certificates never need certbot to edit a vhost.
	acmeWebroot = "/var/www/_letsencrypt"
	// siteMapsFile holds the WebSocket header map, which nginx only allows
	// in the http block. The variable name is the panel's own, so it can't
	// clash with a map the person already has.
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

// RenderVhost is the site's Nginx configuration. withCert false is the
// first version of an HTTPS site: plain HTTP, serving the challenge, so
// Let's Encrypt can check the domain before a certificate exists.
func RenderVhost(recipeID string, s SiteSettings, withCert bool) (string, error) {
	header, err := siteHeader(recipeID, s)
	if err != nil {
		return "", err
	}
	var b strings.Builder
	b.WriteString(header + "\n")

	names := strings.Join(s.Names(), " ")
	tls := s.HTTPS && withCert

	b.WriteString("server {\n    listen 80;\n    listen [::]:80;\n")
	fmt.Fprintf(&b, "    server_name %s;\n\n", names)
	writeACME(&b, s.AuthUser != "")
	switch {
	case tls:
		fmt.Fprintf(&b, "    location / {\n        return 301 https://%s$request_uri;\n    }\n}\n", s.Domain)
	case len(s.Aliases) > 0:
		// Plain HTTP with other names: send them to the canonical one.
		fmt.Fprintf(&b, "    if ($host != %s) {\n        return 301 http://%s$request_uri;\n    }\n", s.Domain, s.Domain)
		writeServed(&b, s, false)
		b.WriteString("}\n")
	case s.WWW:
		// Plain HTTP with www: send www to the canonical name, serve the rest.
		fmt.Fprintf(&b, "    if ($host = www.%s) {\n        return 301 http://%s$request_uri;\n    }\n", s.Domain, s.Domain)
		writeServed(&b, s, false)
		b.WriteString("}\n")
	default:
		writeServed(&b, s, false)
		b.WriteString("}\n")
	}
	if !tls {
		return b.String(), nil
	}

	live := letsencryptLive + s.Domain
	if others := s.Names()[1:]; len(others) > 0 {
		// www and the extra domains only redirect, so they need no login.
		b.WriteString("\nserver {\n    listen 443 ssl;\n    listen [::]:443 ssl;\n")
		fmt.Fprintf(&b, "    server_name %s;\n", strings.Join(others, " "))
		writeTLS(&b, live)
		fmt.Fprintf(&b, "    return 301 https://%s$request_uri;\n}\n", s.Domain)
	}
	b.WriteString("\nserver {\n    listen 443 ssl;\n    listen [::]:443 ssl;\n")
	fmt.Fprintf(&b, "    server_name %s;\n", s.Domain)
	writeTLS(&b, live)
	writeServed(&b, s, true)
	b.WriteString("}\n")
	return b.String(), nil
}

// writeACME serves Let's Encrypt's challenge; on a protected site without
// a login, or the certificate could never be renewed.
func writeACME(b *strings.Builder, auth bool) {
	fmt.Fprintf(b, "    location ^~ /.well-known/acme-challenge/ {\n        root %s;\n        default_type text/plain;\n", acmeWebroot)
	if auth {
		b.WriteString("        auth_basic off;\n")
	}
	b.WriteString("    }\n\n")
}

func writeTLS(b *strings.Builder, live string) {
	fmt.Fprintf(b, "    ssl_certificate %s/fullchain.pem;\n    ssl_certificate_key %s/privkey.pem;\n", live, live)
	// The same zone name and size in every vhost is allowed: they share it.
	b.WriteString("    ssl_protocols TLSv1.2 TLSv1.3;\n    ssl_session_cache shared:panel_tls:10m;\n    ssl_session_timeout 1d;\n\n")
}

// writeServed is what a server block answers besides the challenge. The
// panel's own site answers nothing over plain HTTP (it carries real server
// passwords), not even in the moment before its certificate exists.
func writeServed(b *strings.Builder, s SiteSettings, tls bool) {
	if s.Upstream != UpstreamPanel {
		writeBody(b, s)
		return
	}
	if !tls {
		b.WriteString("    location / {\n        return 404;\n    }\n")
		return
	}
	writePanelBody(b, s)
}

// writePanelBody forwards the panel's base path to its own HTTPS listener
// and answers 404 everywhere else, so the random path keeps scanners
// guessing as it does on the panel's own port. X-Forwarded-For is set, not
// appended: the API trusts this loopback hop (server.trust_proxy's default)
// and takes the client's address from it.
func writePanelBody(b *strings.Builder, s SiteSettings) {
	fmt.Fprintf(b, "    client_max_body_size %dm;\n\n", s.MaxUploadMB)
	fmt.Fprintf(b, "    access_log %s;\n    error_log %s;\n\n", SiteAccessLog(s.Domain), SiteErrorLog(s.Domain))
	fmt.Fprintf(b, "    location = %s {\n        return 301 %s/;\n    }\n\n", s.BasePath, s.BasePath)
	fmt.Fprintf(b, "    location ^~ %s/ {\n", s.BasePath)
	// The panel's certificate is self-signed for its address; this hop
	// never leaves the machine.
	fmt.Fprintf(b, "        proxy_pass https://127.0.0.1:%d;\n", s.Port)
	b.WriteString("        proxy_ssl_verify off;\n")
	b.WriteString("        proxy_http_version 1.1;\n")
	b.WriteString("        proxy_set_header Host $host;\n")
	b.WriteString("        proxy_set_header X-Forwarded-For $remote_addr;\n")
	b.WriteString("        proxy_set_header X-Forwarded-Proto https;\n")
	b.WriteString("        proxy_set_header X-Forwarded-Host $host;\n")
	// The live socket (dashboard, job output) is a WebSocket.
	b.WriteString("        proxy_set_header Upgrade $http_upgrade;\n")
	b.WriteString("        proxy_set_header Connection $panel_connection_upgrade;\n")
	b.WriteString("        proxy_read_timeout 1h;\n")
	// Job output and logs stream as they come.
	b.WriteString("        proxy_buffering off;\n")
	b.WriteString("    }\n\n")
	b.WriteString("    location / {\n        return 404;\n    }\n")
}

// writeBody is what a site serves: its upload limit, then the proxy or
// the static folder.
func writeBody(b *strings.Builder, s SiteSettings) {
	fmt.Fprintf(b, "    client_max_body_size %dm;\n\n", s.MaxUploadMB)
	// Its own log files, so the site's page can show its visits and errors
	// (logrotate's nginx rule already rotates /var/log/nginx/*.log).
	fmt.Fprintf(b, "    access_log %s;\n    error_log %s;\n\n", SiteAccessLog(s.Domain), SiteErrorLog(s.Domain))
	if s.AuthUser != "" {
		fmt.Fprintf(b, "    auth_basic \"%s\";\n    auth_basic_user_file %s;\n\n", s.Domain, s.AuthFile())
	}
	if s.Compress {
		writeGzip(b)
	}
	if s.Upstream == UpstreamFolder {
		fmt.Fprintf(b, "    root %s;\n    index index.html;\n\n    location / {\n        try_files $uri $uri/ =404;\n    }\n", s.Root())
		return
	}
	target := fmt.Sprintf("127.0.0.1:%d", s.Port)
	if s.Upstream == UpstreamAddress {
		target = s.Address
	}
	b.WriteString("    location / {\n")
	fmt.Fprintf(b, "        proxy_pass http://%s;\n", target)
	b.WriteString("        proxy_http_version 1.1;\n")
	b.WriteString("        proxy_set_header Host $host;\n")
	b.WriteString("        proxy_set_header X-Real-IP $remote_addr;\n")
	b.WriteString("        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\n")
	b.WriteString("        proxy_set_header X-Forwarded-Proto $scheme;\n")
	b.WriteString("        proxy_set_header X-Forwarded-Host $host;\n")
	if s.WebSocket {
		b.WriteString("        proxy_set_header Upgrade $http_upgrade;\n")
		b.WriteString("        proxy_set_header Connection $panel_connection_upgrade;\n")
		// A quiet WebSocket would otherwise be cut after a minute.
		b.WriteString("        proxy_read_timeout 1h;\n")
	} else {
		// Keep-alive to the app instead of a new connection per request.
		b.WriteString("        proxy_set_header Connection \"\";\n")
	}
	b.WriteString("    }\n")
}

// writeGzip compresses text answers. text/html is always compressed once
// gzip is on (listing it makes nginx -t warn). Small answers aren't worth
// it, and "proxied any" compresses the app's answers too.
func writeGzip(b *strings.Builder) {
	b.WriteString("    gzip on;\n    gzip_vary on;\n    gzip_proxied any;\n    gzip_comp_level 5;\n    gzip_min_length 1024;\n")
	b.WriteString("    gzip_types text/plain text/css text/javascript application/javascript application/json application/xml image/svg+xml;\n\n")
}

// siteMaps is the http-level map the WebSocket headers use.
const siteMaps = `map $http_upgrade $panel_connection_upgrade {
    default upgrade;
    ''      close;
}
`

// SiteAccessLog and SiteErrorLog are where a site's Nginx logs go.
func SiteAccessLog(domain string) string { return "/var/log/nginx/" + domain + ".access.log" }

// SiteErrorLog is the site's Nginx error log.
func SiteErrorLog(domain string) string { return "/var/log/nginx/" + domain + ".error.log" }
