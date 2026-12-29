package explorer

import (
	"context"

	"panel/helper/internal/protocol"
)

// SiteUse is one Nginx site as the info panel needs it: its name, its
// config file, the folders it serves files from, and the app folders it
// forwards visitors to (an app listening on a port the site proxies to).
type SiteUse struct {
	Name    string
	File    string
	Enabled bool
	Roots   []string
	Apps    []string
}

// sitesOf names the sites that use p: its config file, a folder it serves
// files from, or the folder of an app it forwards to. Changing p may
// change what those sites' visitors get, so the page says so first.
func (s *Service) sitesOf(ctx context.Context, p string) []protocol.FilesSite {
	out := []protocol.FilesSite{}
	if s.Sites == nil {
		return out
	}
	sites, err := s.Sites(ctx)
	if err != nil {
		return out
	}
	for _, site := range sites {
		if how := siteUse(site, p); how != "" {
			out = append(out, protocol.FilesSite{Name: site.Name, File: site.File, Enabled: site.Enabled, Uses: how})
		}
	}
	return out
}

// siteUse is how site uses p, or "" when it doesn't.
func siteUse(site SiteUse, p string) protocol.FilesSiteUses {
	if p == site.File {
		return protocol.FilesSiteUsesConfig
	}
	for _, root := range site.Roots {
		if under(p, root) {
			return protocol.FilesSiteUsesServes
		}
	}
	for _, app := range site.Apps {
		if under(p, app) {
			return protocol.FilesSiteUsesForwards
		}
	}
	return ""
}
