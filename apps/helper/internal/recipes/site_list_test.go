package recipes

import (
	"slices"
	"testing"
)

func TestSiteRootsAndPorts(t *testing.T) {
	conf := `server {
    server_name shop.example.com;
    root /var/www/shop/public;
    # root /var/www/old;
    location /static/ { alias "/srv/assets/"; }
    location /files { root /var/www/$host; }
    location ^~ /.well-known/acme-challenge/ { root /var/www/_letsencrypt; }
    location /api/ { proxy_pass http://127.0.0.1:3000/; }
    location /ws { proxy_pass http://localhost:4000; }
    location /again { proxy_pass http://127.0.0.1:3000/; }
}
`
	roots := SiteRoots(conf)
	if want := []string{"/var/www/shop/public", "/srv/assets"}; !slices.Equal(roots, want) {
		t.Errorf("SiteRoots = %v, want %v (no comments, variables or the shared challenge folder)", roots, want)
	}
	if ports, want := ProxyPorts(conf), []int{3000, 4000}; !slices.Equal(ports, want) {
		t.Errorf("ProxyPorts = %v, want %v", ports, want)
	}
	if got := ProxyPort(conf); got != 3000 {
		t.Errorf("ProxyPort = %d, want the first, 3000", got)
	}
	if got := ProxyPort("server { root /x; }"); got != 0 {
		t.Errorf("ProxyPort without a proxy = %d, want 0", got)
	}
}
