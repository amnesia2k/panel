// Package docker implements the docker.* methods: Docker's containers,
// images, volumes and networks, live CPU and memory, a container's logs,
// and starting, stopping, restarting or removing a container or removing
// an image. It talks to the Engine API through dockerapi, which knows no
// call that creates or reconfigures anything.
package docker

import (
	"context"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"panel/helper/internal/audit"
	"panel/helper/internal/dockerapi"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// dockerBin tells "not installed" from "installed but not running".
const dockerBin = "/usr/bin/docker"

// statsWorkers bounds the stats calls made at once; each takes a moment.
const statsWorkers = 8

// Compose's labels.
const (
	labelProject = "com.docker.compose.project"
	labelService = "com.docker.compose.service"
	labelDir     = "com.docker.compose.project.working_dir"
)

// Engine is the part of dockerapi.Client the methods use; tests fake it.
type Engine interface {
	Version(ctx context.Context) (string, error)
	Containers(ctx context.Context) ([]dockerapi.Container, error)
	Images(ctx context.Context) ([]dockerapi.Image, error)
	Volumes(ctx context.Context) ([]dockerapi.Volume, error)
	Networks(ctx context.Context) ([]dockerapi.Network, error)
	Stats(ctx context.Context, id string) (dockerapi.Stats, error)
	Logs(ctx context.Context, id string, lines int) (string, error)
	Start(ctx context.Context, id string) error
	Stop(ctx context.Context, id string) error
	Restart(ctx context.Context, id string) error
	Remove(ctx context.Context, id string) error
	RemoveImage(ctx context.Context, id string) error
}

// Service answers the docker.* methods.
type Service struct {
	Engine Engine
	// Installed reports whether the docker binary exists.
	Installed func() bool
	// Audit records each change; nil records nothing.
	Audit func(audit.Event)
	Now   func() time.Time
}

// New creates the service for the real socket.
func New(record func(audit.Event)) *Service {
	return &Service{
		Engine: dockerapi.New(dockerapi.Socket),
		Installed: func() bool {
			_, err := os.Stat(dockerBin)
			return err == nil
		},
		Audit: record,
	}
}

// Register adds the methods.
func (s *Service) Register(srv *rpc.Server) {
	rpc.Register(srv, protocol.MethodDockerOverview, s.Overview)
	rpc.Register(srv, protocol.MethodDockerStats, s.Stats)
	rpc.Register(srv, protocol.MethodDockerLogs, s.Logs)
	rpc.Register(srv, protocol.MethodDockerControl, s.Control)
	rpc.Register(srv, protocol.MethodDockerImageRemove, s.ImageRemove)
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

// Overview lists everything Docker has, or says why it can't.
func (s *Service) Overview(ctx context.Context, _ rpc.Caller, _ rpc.NoParams) (protocol.DockerOverviewResult, error) {
	out := protocol.DockerOverviewResult{
		Containers: []protocol.DockerContainer{}, Images: []protocol.DockerImage{},
		Volumes: []protocol.DockerVolume{}, Networks: []protocol.DockerNetwork{},
	}
	installed := s.Installed != nil && s.Installed()
	out.Installed = &installed
	version, err := s.Engine.Version(ctx)
	if err != nil {
		msg := "Docker isn't installed."
		if installed {
			msg = "Docker is installed but isn't running: " + err.Error()
		}
		out.Message = &msg
		return out, nil //nolint:nilerr // Docker being absent is a state to show, not a failure
	}
	out.Available = true
	out.Version = &version

	containers, err := s.Engine.Containers(ctx)
	if err != nil {
		return out, mapErr("list containers", err)
	}
	for _, c := range containers {
		out.Containers = append(out.Containers, ToContainer(c))
	}
	slices.SortFunc(out.Containers, func(a, b protocol.DockerContainer) int { return strings.Compare(a.Name, b.Name) })

	// Images, volumes and networks are extras: a failure leaves them empty
	// rather than hiding the containers.
	if images, err := s.Engine.Images(ctx); err == nil {
		for _, img := range images {
			out.Images = append(out.Images, ToImage(img))
		}
	}
	if volumes, err := s.Engine.Volumes(ctx); err == nil {
		for _, v := range volumes {
			out.Volumes = append(out.Volumes, protocol.DockerVolume{Name: v.Name, Driver: v.Driver, Mountpoint: v.Mountpoint, Project: label(v.Labels, labelProject)})
		}
	}
	if networks, err := s.Engine.Networks(ctx); err == nil {
		for _, n := range networks {
			out.Networks = append(out.Networks, protocol.DockerNetwork{ID: n.ID, Name: n.Name, Driver: n.Driver, Scope: n.Scope, Project: label(n.Labels, labelProject)})
		}
	}
	return out, nil
}

// Stats samples every running container once. The page works out CPU use
// from two samples, so the helper keeps no state between calls.
func (s *Service) Stats(ctx context.Context, _ rpc.Caller, _ rpc.NoParams) (protocol.DockerStatsResult, error) {
	out := protocol.DockerStatsResult{Stats: []protocol.DockerStat{}}
	containers, err := s.Engine.Containers(ctx)
	if errors.Is(err, dockerapi.ErrUnavailable) {
		return out, nil
	}
	if err != nil {
		return out, mapErr("list containers", err)
	}
	var running []string
	for _, c := range containers {
		if c.State == "running" {
			running = append(running, c.ID)
		}
	}
	var mu sync.Mutex
	var wg sync.WaitGroup
	slots := make(chan struct{}, statsWorkers)
	for _, id := range running {
		wg.Add(1)
		go func() {
			defer wg.Done()
			slots <- struct{}{}
			defer func() { <-slots }()
			st, err := s.Engine.Stats(ctx, id)
			if err != nil {
				return // stopped in between: no sample
			}
			mu.Lock()
			out.Stats = append(out.Stats, ToStat(id, st))
			mu.Unlock()
		}()
	}
	wg.Wait()
	return out, nil
}

// Logs returns a container's newest output.
func (s *Service) Logs(ctx context.Context, _ rpc.Caller, p protocol.DockerLogsParams) (protocol.DockerLogsResult, error) {
	text, err := s.Engine.Logs(ctx, p.ID, p.Lines)
	if err != nil {
		return protocol.DockerLogsResult{}, mapErr("read the logs", err)
	}
	return protocol.DockerLogsResult{Text: strings.ToValidUTF8(text, "?")}, nil
}

// Control starts, stops, restarts or removes a container. Removing needs
// the password within 5 minutes; Docker itself refuses a running one.
func (s *Service) Control(ctx context.Context, c rpc.Caller, p protocol.DockerControlParams) (rpc.Empty, error) {
	var run func(context.Context, string) error
	switch p.Action {
	case protocol.DockerControlParamsActionStart:
		run = s.Engine.Start
	case protocol.DockerControlParamsActionStop:
		run = s.Engine.Stop
	case protocol.DockerControlParamsActionRestart:
		run = s.Engine.Restart
	case protocol.DockerControlParamsActionRemove:
		if s.now().Sub(c.LastAuthAt) > rpc.ReauthWindow {
			return rpc.Empty{}, rpc.Errorf(protocol.RpcErrorCodeReauthRequired, "Confirm your password to remove %s.", p.ID)
		}
		run = s.Engine.Remove
	default:
		return rpc.Empty{}, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "unknown action %q", p.Action)
	}
	err := run(ctx, p.ID)
	s.record(c, "docker.control", fmt.Sprintf("%s %s", p.Action, p.ID), err)
	if err != nil {
		return rpc.Empty{}, mapErr(fmt.Sprintf("%s %s", p.Action, p.ID), err)
	}
	return rpc.Empty{}, nil
}

// ImageRemove removes an image no container uses (marked destructive in
// methods.json, so the password is checked before this runs).
func (s *Service) ImageRemove(ctx context.Context, c rpc.Caller, p protocol.DockerImageRemoveParams) (rpc.Empty, error) {
	err := s.Engine.RemoveImage(ctx, p.ID)
	s.record(c, "docker.imageRemove", p.ID, err)
	if err != nil {
		return rpc.Empty{}, mapErr("remove the image", err)
	}
	return rpc.Empty{}, nil
}

func (s *Service) record(c rpc.Caller, action, detail string, err error) {
	if s.Audit == nil {
		return
	}
	if err != nil {
		detail += ": " + err.Error()
	}
	s.Audit(audit.Event{Time: s.now(), Action: action, User: c.User, OK: err == nil, Detail: detail})
}

// mapErr turns Docker's answers into RPC errors the API maps to HTTP.
func mapErr(what string, err error) error {
	if errors.Is(err, dockerapi.ErrUnavailable) {
		return rpc.Errorf(protocol.RpcErrorCodeConflict, "Couldn't %s: Docker isn't running.", what)
	}
	var apiErr *dockerapi.APIError
	if errors.As(err, &apiErr) {
		switch apiErr.Status {
		case 404:
			return rpc.Errorf(protocol.RpcErrorCodeNotFound, "Couldn't %s: %s", what, apiErr.Message)
		case 409:
			return rpc.Errorf(protocol.RpcErrorCodeConflict, "Couldn't %s: %s", what, apiErr.Message)
		}
	}
	return rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't %s: %v", what, err)
}
