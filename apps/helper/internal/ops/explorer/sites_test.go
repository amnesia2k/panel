package explorer

import (
	"context"
	"errors"
	"testing"

	"panel/helper/internal/protocol"
)

func TestSitesOfNamesEachWayASiteUsesAPath(t *testing.T) {
	s := &Service{Sites: func(context.Context) ([]SiteUse, error) {
		return []SiteUse{
			{Name: "shop.example.com", File: "/etc/nginx/sites-available/shop.conf", Enabled: true, Roots: []string{"/var/www/shop/public"}},
			{Name: "api.example.com", File: "/etc/nginx/sites-available/api.conf", Enabled: false, Apps: []string{"/var/www/api"}},
		}, nil
	}}
	cases := map[string][]protocol.FilesSite{
		"/var/www/shop/public/index.html":      {{Name: "shop.example.com", File: "/etc/nginx/sites-available/shop.conf", Enabled: true, Uses: protocol.FilesSiteUsesServes}},
		"/var/www/shop/public":                 {{Name: "shop.example.com", File: "/etc/nginx/sites-available/shop.conf", Enabled: true, Uses: protocol.FilesSiteUsesServes}},
		"/etc/nginx/sites-available/shop.conf": {{Name: "shop.example.com", File: "/etc/nginx/sites-available/shop.conf", Enabled: true, Uses: protocol.FilesSiteUsesConfig}},
		"/var/www/api/.env":                    {{Name: "api.example.com", File: "/etc/nginx/sites-available/api.conf", Enabled: false, Uses: protocol.FilesSiteUsesForwards}},
		// A folder above a site's root isn't served by it, nor is a name that only starts the same.
		"/var/www/shop":         {},
		"/var/www/shop/public2": {},
		"/etc/nginx/nginx.conf": {},
	}
	for p, want := range cases {
		got := s.sitesOf(context.Background(), p)
		if len(got) != len(want) {
			t.Errorf("sitesOf(%q) = %v, want %v", p, got, want)
			continue
		}
		for i := range want {
			if got[i] != want[i] {
				t.Errorf("sitesOf(%q)[%d] = %+v, want %+v", p, i, got[i], want[i])
			}
		}
	}
}

func TestSitesOfIsEmptyWithoutNginx(t *testing.T) {
	if got := (&Service{}).sitesOf(context.Background(), "/var/www/x"); got == nil || len(got) != 0 {
		t.Errorf("no Sites hook: got %v, want an empty list (never null in JSON)", got)
	}
	failing := &Service{Sites: func(context.Context) ([]SiteUse, error) { return nil, errors.New("nginx unreadable") }}
	if got := failing.sitesOf(context.Background(), "/var/www/x"); got == nil || len(got) != 0 {
		t.Errorf("Sites failed: got %v, want an empty list", got)
	}
}
