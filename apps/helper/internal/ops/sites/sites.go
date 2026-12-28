// Package sites implements sites.list: every Nginx site on the server,
// the panel's with their settings and the others read-only. Creating,
// changing and deleting sites are the site and site-remove recipes.
package sites

import (
	"context"

	"panel/helper/internal/protocol"
	"panel/helper/internal/recipes"
	"panel/helper/internal/rpc"
)

// Service reads Nginx's configuration through a prober.
type Service struct {
	Probe recipes.Prober
}

// Register adds the sites.* methods.
func (s *Service) Register(srv *rpc.Server) {
	rpc.Register(srv, protocol.MethodSitesList, s.List)
}

// List reports the layout and every site file.
func (s *Service) List(ctx context.Context, _ rpc.Caller, _ rpc.NoParams) (protocol.SitesListResult, error) {
	layout, files, err := recipes.ListSites(ctx, s.Probe)
	if err != nil {
		return protocol.SitesListResult{}, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't read Nginx's sites: %v", err)
	}
	out := protocol.SitesListResult{Nginx: protocol.SitesListResultNginx(layout), Sites: []protocol.SiteEntry{}}
	for _, f := range files {
		entry := protocol.SiteEntry{File: f.File, Names: f.Names, Managed: f.Settings != nil, Enabled: f.Enabled}
		if f.Settings != nil {
			entry.Settings = settings(*f.Settings)
		}
		if f.ProxyPort != 0 {
			entry.ProxyPort = &f.ProxyPort
		}
		if f.Config != "" {
			entry.Config = &f.Config
		}
		if f.Certificate != nil {
			entry.Certificate = &protocol.SiteCertificate{Names: f.Certificate.Names, ExpiresAt: f.Certificate.NotAfter.UTC()}
		}
		out.Sites = append(out.Sites, entry)
	}
	return out, nil
}

func settings(s recipes.SiteSettings) *protocol.SiteSettings {
	out := &protocol.SiteSettings{
		Domain: s.Domain, Www: s.WWW, Upstream: protocol.SiteSettingsUpstream(s.Upstream), Https: s.HTTPS,
		Websocket: s.WebSocket, MaxUploadMb: s.MaxUploadMB, Enabled: s.Enabled, Compress: s.Compress,
		Aliases: s.Aliases,
	}
	if s.AuthUser != "" {
		out.AuthUser = &s.AuthUser
	}
	if s.Port != 0 {
		out.Port = &s.Port
	}
	if s.Address != "" {
		out.Address = &s.Address
	}
	if s.Staging {
		out.Staging = &s.Staging
	}
	if s.BasePath != "" {
		out.BasePath = &s.BasePath
	}
	if s.File != "" {
		out.File = &s.File
	}
	if s.Custom {
		out.Custom = &s.Custom
	}
	return out
}
