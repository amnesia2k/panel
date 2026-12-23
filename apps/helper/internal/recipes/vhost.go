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
	webRoot   = "/var/www/"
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
}

// Names are the host names the site answers to, the canonical one first.
func (s SiteSettings) Names() []string {
	if s.WWW {
		return []string{s.Domain, "www." + s.Domain}
	}
	return []string{s.Domain}
}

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

// RenderVhost is the site's Nginx configuration. withCert false is the
// first version of an HTTPS site: plain HTTP, serving the challenge, so
// Let's Encrypt can check the domain before a certificate exists.
func RenderVhost(recipeID string, s SiteSettings, withCert bool) (string, error) {
	meta, err := json.Marshal(s)
	if err != nil {
		return "", err
	}
	var b strings.Builder
	b.WriteString(managedMarker("#", recipeID))
	b.WriteString(siteMetaPrefix + string(meta) + "\n\n")

	names := strings.Join(s.Names(), " ")
	tls := s.HTTPS && withCert

	b.WriteString("server {\n    listen 80;\n    listen [::]:80;\n")
	fmt.Fprintf(&b, "    server_name %s;\n\n", names)
	writeACME(&b)
	switch {
	case tls:
		fmt.Fprintf(&b, "    location / {\n        return 301 https://%s$request_uri;\n    }\n}\n", s.Domain)
	case s.WWW:
		// Plain HTTP with www: send www to the canonical name, serve the rest.
		fmt.Fprintf(&b, "    if ($host = www.%s) {\n        return 301 http://%s$request_uri;\n    }\n", s.Domain, s.Domain)
		writeBody(&b, s)
		b.WriteString("}\n")
	default:
		writeBody(&b, s)
		b.WriteString("}\n")
	}
	if !tls {
		return b.String(), nil
	}

	live := letsencryptLive + s.Domain
	if s.WWW {
		b.WriteString("\nserver {\n    listen 443 ssl;\n    listen [::]:443 ssl;\n")
		fmt.Fprintf(&b, "    server_name www.%s;\n", s.Domain)
		writeTLS(&b, live)
		fmt.Fprintf(&b, "    return 301 https://%s$request_uri;\n}\n", s.Domain)
	}
	b.WriteString("\nserver {\n    listen 443 ssl;\n    listen [::]:443 ssl;\n")
	fmt.Fprintf(&b, "    server_name %s;\n", s.Domain)
	writeTLS(&b, live)
	writeBody(&b, s)
	b.WriteString("}\n")
	return b.String(), nil
}

func writeACME(b *strings.Builder) {
	fmt.Fprintf(b, "    location ^~ /.well-known/acme-challenge/ {\n        root %s;\n        default_type text/plain;\n    }\n\n", acmeWebroot)
}

func writeTLS(b *strings.Builder, live string) {
	fmt.Fprintf(b, "    ssl_certificate %s/fullchain.pem;\n    ssl_certificate_key %s/privkey.pem;\n", live, live)
	// The same zone name and size in every vhost is allowed: they share it.
	b.WriteString("    ssl_protocols TLSv1.2 TLSv1.3;\n    ssl_session_cache shared:panel_tls:10m;\n    ssl_session_timeout 1d;\n\n")
}

// writeBody is what a site serves: its upload limit, then the proxy or
// the static folder.
func writeBody(b *strings.Builder, s SiteSettings) {
	fmt.Fprintf(b, "    client_max_body_size %dm;\n\n", s.MaxUploadMB)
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
