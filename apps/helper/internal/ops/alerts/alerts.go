// Package alerts implements alerts.facts: the few facts from root that the
// API's alert checker needs (failed units, stopped containers, the panel's
// sites and their certificate dates).
//
// It is a public method because the checker runs on a timer, when nobody
// may be logged in to lend it a session. So it returns problems only, never
// a unit's settings, a container's environment or a site's configuration.
package alerts

import (
	"context"
	"regexp"
	"slices"
	"strconv"

	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// Service gathers the facts through the other ops' own readers, so the
// alert checker sees exactly what the Services, Docker and Sites pages see.
type Service struct {
	Units      func(ctx context.Context) (protocol.ServicesListResult, error)
	Containers func(ctx context.Context) (protocol.DockerOverviewResult, error)
	Sites      func(ctx context.Context) (protocol.SitesListResult, error)
}

// Register adds alerts.facts.
func (s *Service) Register(srv *rpc.Server) {
	rpc.Register(srv, protocol.MethodAlertsFacts, s.Facts)
}

// Facts reads every source. A source that fails comes back with ok false
// instead of failing the call: the checker must not read "couldn't ask
// systemd" as "nothing has failed".
func (s *Service) Facts(ctx context.Context, _ rpc.Caller, _ rpc.NoParams) (protocol.AlertsFactsResult, error) {
	return protocol.AlertsFactsResult{
		Units:      s.units(ctx),
		Containers: s.containers(ctx),
		Sites:      s.sites(ctx),
	}, nil
}

func (s *Service) units(ctx context.Context) protocol.AlertsFactsUnits {
	out := protocol.AlertsFactsUnits{Failed: []string{}}
	list, err := s.Units(ctx)
	if err != nil {
		return out
	}
	out.Ok = true
	for _, u := range list.Units {
		if u.Active == "failed" {
			out.Failed = append(out.Failed, u.Name)
		}
	}
	slices.Sort(out.Failed)
	return out
}

func (s *Service) containers(ctx context.Context) protocol.AlertsFactsContainers {
	out := protocol.AlertsFactsContainers{Stopped: []protocol.AlertsStoppedContainer{}}
	overview, err := s.Containers(ctx)
	if err != nil {
		return out
	}
	out.Ok = true
	out.Available = overview.Available
	for _, c := range overview.Containers {
		if c.State != "exited" && c.State != "dead" {
			continue
		}
		out.Stopped = append(out.Stopped, protocol.AlertsStoppedContainer{Name: c.Name, State: c.State, ExitCode: ExitCode(c.Status)})
	}
	return out
}

func (s *Service) sites(ctx context.Context) protocol.AlertsFactsSites {
	out := protocol.AlertsFactsSites{Sites: []protocol.AlertsSite{}}
	list, err := s.Sites(ctx)
	if err != nil {
		return out
	}
	out.Ok = true
	for _, site := range list.Sites {
		// Only the panel's own sites: a hand-made vhost may be a catch-all
		// or an internal name nobody could reach from outside.
		if site.Settings == nil || !site.Settings.Enabled || !site.Enabled {
			continue
		}
		entry := protocol.AlertsSite{Domain: site.Settings.Domain, Https: site.Settings.Https}
		if site.Certificate != nil {
			at := site.Certificate.ExpiresAt
			entry.CertificateExpiresAt = &at
		}
		out.Sites = append(out.Sites, entry)
	}
	return out
}

var exitedStatus = regexp.MustCompile(`^Exited \((-?\d+)\)`)

// ExitCode reads the code from Docker's status ("Exited (137) 2 hours
// ago"), or -1 when the status carries none (a dead container).
func ExitCode(status string) int {
	m := exitedStatus.FindStringSubmatch(status)
	if m == nil {
		return -1
	}
	code, err := strconv.Atoi(m[1])
	if err != nil {
		return -1
	}
	return code
}
