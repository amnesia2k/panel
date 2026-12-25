// Package tools implements tools.list: each command-line tool Panel
// offers, whether it is installed, where it came from and the version apt
// would install. Installing and removing one go through the tool and
// tool-remove recipes, so they are previewed, journaled and undoable.
package tools

import (
	"context"
	"fmt"
	"os"
	"strings"
	"time"

	"panel/helper/internal/execx"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

const (
	dpkgQueryBin = "/usr/bin/dpkg-query"
	aptCacheBin  = "/usr/bin/apt-cache"
	queryTimeout = 30 * time.Second
	// maxQueryOutput bounds one answer: a few lines for each of the tools.
	maxQueryOutput = 1 << 20
)

// Runner runs a read-only query and returns its standard output.
type Runner func(ctx context.Context, path string, args ...string) ([]byte, error)

// Service answers tools.list.
type Service struct {
	Run Runner
	// Root is prepended to PATH lookups, for tests.
	Root string
}

// New creates the service for the real machine.
func New() *Service { return &Service{Run: run} }

// Register adds the tools.* methods.
func (s *Service) Register(srv *rpc.Server) {
	rpc.Register(srv, protocol.MethodToolsList, s.List)
}

// List detects every tool in the catalog.
func (s *Service) List(ctx context.Context, _ rpc.Caller, _ rpc.NoParams) (protocol.ToolsListResult, error) {
	names := make([]string, len(Catalog))
	for i, t := range Catalog {
		names[i] = t.Package
	}
	args := append([]string{"--show", "--showformat=${Package}\t${Version}\t${db:Status-Abbrev}\n"}, names...)
	dpkgOut, err := s.Run(ctx, dpkgQueryBin, args...)
	if err != nil {
		return protocol.ToolsListResult{}, rpc.Errorf(protocol.RpcErrorCodeInternal, "reading the installed packages: %v", err)
	}
	installed := ParseDpkg(dpkgOut)
	// The candidate is a nicety: a server without package lists (apt-get
	// update never ran) still shows what is installed.
	candidates := map[string]string{}
	if out, err := s.Run(ctx, aptCacheBin, append([]string{"policy"}, names...)...); err == nil {
		candidates = ParseCandidates(out)
	}
	tools := make([]protocol.ToolInfo, 0, len(Catalog))
	for _, t := range Catalog {
		tools = append(tools, s.describe(t, installed[t.Package], candidates[t.Package]))
	}
	return protocol.ToolsListResult{Tools: tools}, nil
}

func (s *Service) describe(t Tool, pkg Package, candidate string) protocol.ToolInfo {
	info := protocol.ToolInfo{
		ID: t.ID, Name: t.Name, Package: t.Package, Command: t.Command,
		Purpose: t.Purpose, About: t.About, Examples: make([]protocol.ToolExample, 0, len(t.Examples)),
		Source: protocol.ToolInfoSourceNone, Candidate: candidate,
		Path: findCommand(s.Root, t.Command), Settings: t.Settings, Release: t.Release,
		Config: len(t.ConfigFiles) > 0,
	}
	for _, e := range t.Examples {
		info.Examples = append(info.Examples, protocol.ToolExample{Command: e.Command, What: e.What})
	}
	release := readMarker(s.Root, t.ReleaseMarker)
	switch {
	case release != "" && strings.HasPrefix(info.Path, "/usr/local/"):
		// Panel's release, linked in /usr/local/bin, is what runs: it
		// comes before /usr/bin on PATH even when apt's copy is installed.
		info.Installed, info.Source, info.Version = true, protocol.ToolInfoSourceRelease, release
	case pkg.Installed:
		info.Installed, info.Source, info.Version = true, protocol.ToolInfoSourceApt, pkg.Version
	case strings.HasPrefix(info.Path, "/snap/"):
		info.Installed, info.Source = true, protocol.ToolInfoSourceSnap
	case info.Path != "":
		// On PATH but no package owns it: built from source, a release
		// binary, or another package manager. Panel leaves it alone.
		info.Installed, info.Source = true, protocol.ToolInfoSourceManual
	}
	return info
}

// readMarker reads the version file a release recipe writes, "" if none.
func readMarker(root, path string) string {
	if path == "" {
		return ""
	}
	b, err := os.ReadFile(root + path) // #nosec G304 -- a fixed path from the catalog
	if err != nil || len(b) > 64 {
		return ""
	}
	return strings.TrimSpace(string(b))
}

func run(ctx context.Context, path string, args ...string) ([]byte, error) {
	res, err := execx.Run(ctx, execx.Cmd{Path: path, Args: args, Timeout: queryTimeout, MaxOutput: maxQueryOutput})
	if err != nil {
		return nil, err
	}
	// dpkg-query exits 1 when some package was never installed, after
	// printing the ones it knows; that is the normal answer here.
	if res.ExitCode > 1 || (res.ExitCode == 1 && path != dpkgQueryBin) {
		return nil, fmt.Errorf("%s exited %d: %s", path, res.ExitCode, strings.TrimSpace(string(res.Stderr)))
	}
	return res.Stdout, nil
}
