package alerts

import (
	"context"
	"errors"
	"testing"
	"time"

	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

func TestExitCode(t *testing.T) {
	cases := map[string]int{
		"Exited (0) 2 days ago":    0,
		"Exited (137) 2 hours ago": 137,
		"Up 3 hours":               -1,
		"Dead":                     -1,
	}
	for status, want := range cases {
		if got := ExitCode(status); got != want {
			t.Errorf("ExitCode(%q) = %d, want %d", status, got, want)
		}
	}
}

func TestFactsKeepsOnlyProblems(t *testing.T) {
	expires := time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)
	s := &Service{
		Units: func(context.Context) (protocol.ServicesListResult, error) {
			return protocol.ServicesListResult{Units: []protocol.ServiceUnit{
				{Name: "nginx.service", Active: "active"},
				{Name: "worker.service", Active: "failed"},
			}}, nil
		},
		Containers: func(context.Context) (protocol.DockerOverviewResult, error) {
			return protocol.DockerOverviewResult{Available: true, Containers: []protocol.DockerContainer{
				{Name: "web", State: "running", Status: "Up 3 hours"},
				{Name: "job", State: "exited", Status: "Exited (1) 5 minutes ago"},
			}}, nil
		},
		Sites: func(context.Context) (protocol.SitesListResult, error) {
			return protocol.SitesListResult{Sites: []protocol.SiteEntry{
				{Enabled: true, Settings: &protocol.SiteSettings{Domain: "example.com", Https: true, Enabled: true}, Certificate: &protocol.SiteCertificate{ExpiresAt: expires}},
				{Enabled: false, Settings: &protocol.SiteSettings{Domain: "off.example.com", Enabled: false}},
				{Enabled: true, Names: []string{"_"}},
			}}, nil
		},
	}
	got, err := s.Facts(context.Background(), rpc.Caller{}, rpc.NoParams{})
	if err != nil {
		t.Fatal(err)
	}
	if !got.Units.Ok || len(got.Units.Failed) != 1 || got.Units.Failed[0] != "worker.service" {
		t.Errorf("units = %+v", got.Units)
	}
	if len(got.Containers.Stopped) != 1 || got.Containers.Stopped[0].ExitCode != 1 {
		t.Errorf("containers = %+v", got.Containers)
	}
	if len(got.Sites.Sites) != 1 || got.Sites.Sites[0].Domain != "example.com" || !got.Sites.Sites[0].CertificateExpiresAt.Equal(expires) {
		t.Errorf("sites = %+v", got.Sites)
	}
}

func TestFactsMarksAFailedSource(t *testing.T) {
	fail := errors.New("down")
	s := &Service{
		Units: func(context.Context) (protocol.ServicesListResult, error) { return protocol.ServicesListResult{}, fail },
		Containers: func(context.Context) (protocol.DockerOverviewResult, error) {
			return protocol.DockerOverviewResult{}, fail
		},
		Sites: func(context.Context) (protocol.SitesListResult, error) { return protocol.SitesListResult{}, fail },
	}
	got, _ := s.Facts(context.Background(), rpc.Caller{}, rpc.NoParams{})
	if got.Units.Ok || got.Containers.Ok || got.Sites.Ok {
		t.Errorf("a failed source must say so: %+v", got)
	}
}
