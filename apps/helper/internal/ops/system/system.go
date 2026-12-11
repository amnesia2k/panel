// Package system implements the system.* RPC methods.
package system

import (
	"bufio"
	"bytes"
	"context"
	"os"
	"runtime"
	"strings"
	"time"

	"panel/helper/internal/execx"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// NoParams is kept as a local name for readability.
type NoParams = rpc.NoParams

// Service holds state for the system methods.
type Service struct {
	Version string
	started time.Time
	// Root is prepended to file paths; tests point it at a fake filesystem.
	Root string
}

// New creates the service.
func New(version string) *Service {
	return &Service{Version: version, started: time.Now()}
}

// Register adds the system.* methods to the server.
func (s *Service) Register(srv *rpc.Server) {
	rpc.Register(srv, protocol.MethodSystemPing, s.Ping)
	rpc.Register(srv, protocol.MethodSystemInfo, s.Info)
}

// Ping reports that the helper is alive.
func (s *Service) Ping(_ context.Context, _ rpc.Caller, _ NoParams) (protocol.SystemPingResult, error) {
	return protocol.SystemPingResult{
		Version:       s.Version,
		UptimeSeconds: int(time.Since(s.started).Seconds()),
	}, nil
}

// Info returns basic facts about the machine.
func (s *Service) Info(ctx context.Context, _ rpc.Caller, _ NoParams) (protocol.SystemInfoResult, error) {
	host, _ := os.Hostname()
	return protocol.SystemInfoResult{
		Hostname:       host,
		Os:             s.osPrettyName(),
		Kernel:         s.readTrim("/proc/sys/kernel/osrelease"),
		Arch:           runtime.GOARCH,
		Virtualization: detectVirt(ctx),
	}, nil
}

func (s *Service) readTrim(path string) string {
	b, err := os.ReadFile(s.Root + path) // #nosec G304 -- callers pass fixed /proc paths, never user input.
	if err != nil {
		return "unknown"
	}
	return strings.TrimSpace(string(b))
}

func (s *Service) osPrettyName() string {
	b, err := os.ReadFile(s.Root + "/etc/os-release")
	if err != nil {
		return "unknown"
	}
	return ParseOSRelease(b)["PRETTY_NAME"]
}

// ParseOSRelease parses the KEY=value format of /etc/os-release.
func ParseOSRelease(b []byte) map[string]string {
	out := map[string]string{}
	sc := bufio.NewScanner(bytes.NewReader(b))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		v = strings.TrimSpace(v)
		if len(v) >= 2 && (v[0] == '"' || v[0] == '\'') && v[len(v)-1] == v[0] {
			v = v[1 : len(v)-1]
		}
		out[strings.TrimSpace(k)] = v
	}
	return out
}

func detectVirt(ctx context.Context) string {
	res, err := execx.Run(ctx, execx.Cmd{Path: "/usr/bin/systemd-detect-virt", Timeout: 5 * time.Second, MaxOutput: 256})
	if err != nil {
		return "unknown"
	}
	// Exit code 1 with output "none" means bare metal.
	v := strings.TrimSpace(string(res.Stdout))
	if v == "" {
		return "unknown"
	}
	return v
}
