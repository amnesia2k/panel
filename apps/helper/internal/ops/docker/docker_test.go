package docker

import (
	"context"
	"errors"
	"testing"
	"time"

	"panel/helper/internal/audit"
	"panel/helper/internal/dockerapi"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// fakeEngine answers like a daemon with two containers, one running.
type fakeEngine struct {
	down    bool
	calls   []string
	failing error
}

func (f *fakeEngine) Version(context.Context) (string, error) {
	if f.down {
		return "", dockerapi.ErrUnavailable
	}
	return "27.4.1", nil
}

func (f *fakeEngine) Containers(context.Context) ([]dockerapi.Container, error) {
	if f.down {
		return nil, dockerapi.ErrUnavailable
	}
	return []dockerapi.Container{
		{ID: "b2", Names: []string{"/worker"}, State: "exited", Status: "Exited (0) 2 days ago"},
		{ID: "a1", Names: []string{"/api"}, State: "running", Labels: map[string]string{labelProject: "shop", labelService: "api", labelDir: "/var/www/shop"},
			Ports: []dockerapi.Port{{IP: "0.0.0.0", PrivatePort: 3000, PublicPort: 8080, Type: "tcp"}, {IP: "::", PrivatePort: 3000, PublicPort: 8080, Type: "tcp"}, {PrivatePort: 9229, Type: "tcp"}}},
	}, nil
}

func (f *fakeEngine) Images(context.Context) ([]dockerapi.Image, error) {
	return []dockerapi.Image{{ID: "sha256:1", RepoTags: []string{"<none>:<none>"}, Containers: -1}, {ID: "sha256:2", RepoTags: []string{"node:22"}, Containers: 1}}, nil
}

func (f *fakeEngine) Volumes(context.Context) ([]dockerapi.Volume, error) {
	return []dockerapi.Volume{{Name: "shop_db", Driver: "local", Labels: map[string]string{labelProject: "shop"}}}, nil
}

func (f *fakeEngine) Networks(context.Context) ([]dockerapi.Network, error) {
	return []dockerapi.Network{{ID: "n1", Name: "bridge", Driver: "bridge", Scope: "local"}}, nil
}

func (f *fakeEngine) Stats(_ context.Context, id string) (dockerapi.Stats, error) {
	var s dockerapi.Stats
	s.CPU.Usage.Total, s.CPU.System, s.CPU.Online = 500, 10000, 2
	s.Memory.Usage, s.Memory.Limit = 2048, 8192
	return s, nil
}

func (f *fakeEngine) Logs(context.Context, string, int) (string, error) { return "ok\n", nil }

func (f *fakeEngine) act(name string) error {
	f.calls = append(f.calls, name)
	return f.failing
}

func (f *fakeEngine) Start(_ context.Context, id string) error   { return f.act("start " + id) }
func (f *fakeEngine) Stop(_ context.Context, id string) error    { return f.act("stop " + id) }
func (f *fakeEngine) Restart(_ context.Context, id string) error { return f.act("restart " + id) }
func (f *fakeEngine) Remove(_ context.Context, id string) error  { return f.act("remove " + id) }
func (f *fakeEngine) RemoveImage(_ context.Context, id string) error {
	return f.act("rmi " + id)
}

func code(err error) protocol.RpcErrorCode {
	var e *rpc.Error
	if errors.As(err, &e) {
		return e.Code
	}
	return ""
}

func TestOverview(t *testing.T) {
	s := &Service{Engine: &fakeEngine{}, Installed: func() bool { return true }}
	out, err := s.Overview(context.Background(), rpc.Caller{}, rpc.NoParams{})
	if err != nil || !out.Available || *out.Version != "27.4.1" {
		t.Fatalf("out = %+v, %v", out, err)
	}
	if out.Containers[0].Name != "api" || out.Containers[1].Name != "worker" {
		t.Fatalf("not sorted by name: %+v", out.Containers)
	}
	api := out.Containers[0]
	if len(api.Ports) != 2 || *api.Ports[0].Public != 8080 || api.Ports[1].Public != nil || *api.Project != "shop" || *api.WorkingDir != "/var/www/shop" {
		t.Fatalf("api = %+v", api)
	}
	if len(out.Images[0].Tags) != 0 || out.Images[1].Tags[0] != "node:22" || *out.Volumes[0].Project != "shop" || out.Networks[0].Name != "bridge" {
		t.Fatalf("extras = %+v %+v %+v", out.Images, out.Volumes, out.Networks)
	}
}

func TestOverviewWhenDockerIsMissing(t *testing.T) {
	for _, installed := range []bool{false, true} {
		s := &Service{Engine: &fakeEngine{down: true}, Installed: func() bool { return installed }}
		out, err := s.Overview(context.Background(), rpc.Caller{}, rpc.NoParams{})
		if err != nil || out.Available || *out.Installed != installed || out.Message == nil || out.Containers == nil {
			t.Fatalf("installed=%v: %+v, %v", installed, out, err)
		}
	}
}

func TestStatsSamplesRunningOnly(t *testing.T) {
	s := &Service{Engine: &fakeEngine{}}
	out, err := s.Stats(context.Background(), rpc.Caller{}, rpc.NoParams{})
	if err != nil || len(out.Stats) != 1 || out.Stats[0].ID != "a1" || out.Stats[0].MemoryUsed != 2048 || out.Stats[0].OnlineCpus != 2 {
		t.Fatalf("stats = %+v, %v", out, err)
	}
	down, err := (&Service{Engine: &fakeEngine{down: true}}).Stats(context.Background(), rpc.Caller{}, rpc.NoParams{})
	if err != nil || len(down.Stats) != 0 {
		t.Fatalf("down = %+v, %v", down, err)
	}
}

func TestControl(t *testing.T) {
	now := time.Now()
	var events []audit.Event
	f := &fakeEngine{}
	s := &Service{Engine: f, Now: func() time.Time { return now }, Audit: func(e audit.Event) { events = append(events, e) }}
	fresh := rpc.Caller{User: "ola", LastAuthAt: now}
	stale := rpc.Caller{User: "ola", LastAuthAt: now.Add(-time.Hour)}

	if _, err := s.Control(context.Background(), stale, protocol.DockerControlParams{ID: "api", Action: "restart"}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Control(context.Background(), stale, protocol.DockerControlParams{ID: "worker", Action: "remove"}); code(err) != protocol.RpcErrorCodeReauthRequired {
		t.Fatalf("remove without the password: %v", err)
	}
	if _, err := s.Control(context.Background(), fresh, protocol.DockerControlParams{ID: "worker", Action: "remove"}); err != nil {
		t.Fatal(err)
	}
	if len(f.calls) != 2 || f.calls[0] != "restart api" || f.calls[1] != "remove worker" {
		t.Fatalf("calls = %v", f.calls)
	}
	if len(events) != 2 || events[1].Detail != "remove worker" || !events[1].OK {
		t.Fatalf("events = %+v", events)
	}

	f.failing = &dockerapi.APIError{Status: 409, Message: "You cannot remove a running container"}
	if _, err := s.Control(context.Background(), fresh, protocol.DockerControlParams{ID: "api", Action: "remove"}); code(err) != protocol.RpcErrorCodeConflict {
		t.Fatalf("running remove: %v", err)
	}
	f.failing = &dockerapi.APIError{Status: 404, Message: "No such container"}
	if _, err := s.ImageRemove(context.Background(), fresh, protocol.DockerImageRemoveParams{ID: "sha256:abcdefabcdef"}); code(err) != protocol.RpcErrorCodeNotFound {
		t.Fatalf("image remove: %v", err)
	}
	if events[len(events)-1].OK {
		t.Error("a failed removal is audited as failed")
	}
}
