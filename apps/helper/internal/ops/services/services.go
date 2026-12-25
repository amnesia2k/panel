// Package services implements the services.* methods: the server's systemd
// services, one unit's details and recent journal, and starting, stopping,
// restarting, reloading, enabling or disabling one. Units the server can't
// do without (SSH, D-Bus, systemd's own) need the password again and the
// name typed; the panel's own units are left to Settings and panelctl.
package services

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"panel/helper/internal/audit"
	"panel/helper/internal/execx"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// Commands, by absolute path.
const (
	systemctlBin  = "/usr/bin/systemctl"
	journalctlBin = "/usr/bin/journalctl"
)

const (
	// readTimeout bounds list and show; both answer in well under a second.
	readTimeout = 15 * time.Second
	// controlTimeout is longer: stopping a service waits for it, and
	// systemd's own default stop timeout is 90 seconds.
	controlTimeout = 100 * time.Second
	// defaultJournalLines is what the unit page shows unless asked for more.
	defaultJournalLines = 100
	// maxListOutput fits thousands of units.
	maxListOutput = 8 << 20
	// maxJournalBytes keeps one answer small; the newest lines are kept.
	maxJournalBytes = 256 << 10
)

// unitName is a service unit's name as systemd writes it (escaped names
// use \x2d). It may not start with "-", so it can't be read as an option;
// every command also puts "--" before it.
var unitName = regexp.MustCompile(`^[A-Za-z0-9_@:.\\][A-Za-z0-9_@:.\\-]{0,250}\.service$`)

// Runner runs a command and returns its output; a non-zero exit is an
// error carrying what it printed. Tests replace it.
type Runner func(ctx context.Context, timeout time.Duration, path string, args ...string) ([]byte, error)

// Service talks to systemd through systemctl and journalctl.
type Service struct {
	Run Runner
	// Audit records each control action; nil records nothing.
	Audit func(audit.Event)
	Now   func() time.Time
}

// New creates the service with the real runner.
func New(record func(audit.Event)) *Service { return &Service{Run: run, Audit: record} }

// Register adds the methods.
func (s *Service) Register(srv *rpc.Server) {
	rpc.Register(srv, protocol.MethodServicesList, s.List)
	rpc.Register(srv, protocol.MethodServicesGet, s.Get)
	rpc.Register(srv, protocol.MethodServicesControl, s.Control)
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

// List returns every service unit: those systemd has loaded, and installed
// ones nothing has started yet (so a disabled service can be started).
func (s *Service) List(ctx context.Context, _ rpc.Caller, _ rpc.NoParams) (protocol.ServicesListResult, error) {
	loaded, err := s.Run(ctx, readTimeout, systemctlBin, "list-units", "--type=service", "--all",
		"--plain", "--no-legend", "--no-pager", "--output=json")
	if err != nil {
		return protocol.ServicesListResult{}, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't list services: %v", err)
	}
	// Unit files only add the enabled state and not-yet-loaded units, so a
	// failure here still shows the running ones.
	files, _ := s.Run(ctx, readTimeout, systemctlBin, "list-unit-files", "--type=service",
		"--plain", "--no-legend", "--no-pager", "--output=json")
	units := Merge(ParseUnits(loaded), ParseUnitFiles(files))
	return protocol.ServicesListResult{Units: units}, nil
}

// Get returns one unit's state and its newest journal lines.
func (s *Service) Get(ctx context.Context, _ rpc.Caller, p protocol.ServicesGetParams) (protocol.ServicesGetResult, error) {
	if !unitName.MatchString(p.Name) {
		return protocol.ServicesGetResult{}, badName(p.Name)
	}
	props, err := s.show(ctx, p.Name)
	if err != nil {
		return protocol.ServicesGetResult{}, err
	}
	lines := defaultJournalLines
	if p.Lines != nil {
		lines = *p.Lines
	}
	journal, err := s.Run(ctx, readTimeout, journalctlBin, "--quiet", "--no-pager", "--output=short-iso",
		"--lines="+strconv.Itoa(lines), "--unit="+p.Name)
	text := string(journal)
	if err != nil {
		text = "The journal couldn't be read: " + err.Error()
	}
	if len(text) > maxJournalBytes {
		text = text[len(text)-maxJournalBytes:]
	}
	out := Detail(p.Name, props)
	out.Journal = strings.ToValidUTF8(text, "?")
	return out, nil
}

// Control runs one systemctl action on a unit and returns its new state.
func (s *Service) Control(ctx context.Context, c rpc.Caller, p protocol.ServicesControlParams) (protocol.ServicesControlResult, error) {
	if !unitName.MatchString(p.Name) {
		return protocol.ServicesControlResult{}, badName(p.Name)
	}
	action := string(p.Action)
	if err := s.allowed(c, p); err != nil {
		return protocol.ServicesControlResult{}, err
	}
	_, runErr := s.Run(ctx, controlTimeout, systemctlBin, action, "--no-pager", "--", p.Name)
	if s.Audit != nil {
		detail := action + " " + p.Name
		if runErr != nil {
			detail += ": " + runErr.Error()
		}
		s.Audit(audit.Event{Time: s.now(), Action: "services.control", User: c.User, OK: runErr == nil, Detail: detail})
	}
	if runErr != nil {
		return protocol.ServicesControlResult{}, rpc.Errorf(protocol.RpcErrorCodeConflict,
			"Couldn't %s %s: %v. Its recent log lines usually say why.", action, p.Name, runErr)
	}
	props, err := s.show(ctx, p.Name)
	if err != nil {
		return protocol.ServicesControlResult{}, err
	}
	return protocol.ServicesControlResult{Unit: Detail(p.Name, props).Unit}, nil
}

// allowed applies the unit's guard to the action.
func (s *Service) allowed(c rpc.Caller, p protocol.ServicesControlParams) error {
	name := strings.TrimSuffix(p.Name, ".service")
	switch Guard(p.Name) {
	case protocol.ServiceUnitGuardLocked:
		return rpc.Errorf(protocol.RpcErrorCodeForbidden,
			"%s runs the panel itself, so it isn't controlled from here. Restart the panel from Settings, or use `sudo panelctl` over SSH.", name)
	case protocol.ServiceUnitGuardConfirm:
		if !Risky(p.Action) {
			return nil
		}
		if s.now().Sub(c.LastAuthAt) > rpc.ReauthWindow {
			return rpc.Errorf(protocol.RpcErrorCodeReauthRequired, "%s keeps the server reachable. Confirm your password to %s it.", name, p.Action)
		}
		if p.Confirm == nil || strings.TrimSpace(*p.Confirm) != name {
			return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "Type %s to confirm: %sing it can cut off your access to the server.", name, p.Action)
		}
	}
	return nil
}

// show reads the properties the panel shows, and turns "no such unit" into
// not_found.
func (s *Service) show(ctx context.Context, name string) (map[string]string, error) {
	raw, err := s.Run(ctx, readTimeout, systemctlBin, "show", "--no-pager",
		"--property="+strings.Join(showProperties, ","), "--", name)
	if err != nil {
		return nil, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't read %s: %v", name, err)
	}
	props := ParseShow(raw)
	if props["LoadState"] == "not-found" && props["UnitFileState"] == "" {
		return nil, rpc.Errorf(protocol.RpcErrorCodeNotFound, "There is no service called %s on this server.", name)
	}
	return props, nil
}

func badName(name string) error {
	return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%q isn't a service name (they end in .service).", name)
}

func run(ctx context.Context, timeout time.Duration, path string, args ...string) ([]byte, error) {
	res, err := execx.Run(ctx, execx.Cmd{Path: path, Args: args, Timeout: timeout, MaxOutput: maxListOutput})
	if err != nil {
		return nil, err
	}
	if res.ExitCode != 0 {
		msg := strings.TrimSpace(string(res.Stderr))
		if msg == "" {
			msg = fmt.Sprintf("exit status %d", res.ExitCode)
		}
		return res.Stdout, errors.New(msg)
	}
	return res.Stdout, nil
}
