// Package update implements panel.update and panel.updateStatus: updating
// the panel from Settings → Updates. It runs the installer that shipped with
// the running release (the one `panelctl update` runs over SSH), so the
// browser gets the same signature check, database backup, health check and
// automatic rollback. The installer runs in its own transient systemd unit:
// it restarts panel-helper and panel-api, and must outlive both.
package update

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"panel/helper/internal/execx"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// Service starts updates and reports how the last one went.
type Service struct {
	// Version is the release this helper runs.
	Version string
	// StateDir is /var/lib/panel; updates keep their records in updates/.
	StateDir string
	// OptDir is /opt/panel, where releases are installed.
	OptDir string
	// Busy reports a running setup job: an update would restart the helper
	// under it.
	Busy func() bool
	Run  func(ctx context.Context, path string, args ...string) (execx.Result, error)
	Now  func() time.Time
}

// Register adds the panel.* methods.
func (s *Service) Register(srv *rpc.Server) {
	rpc.Register(srv, protocol.MethodPanelUpdate, s.Update)
	rpc.Register(srv, protocol.MethodPanelUpdateStatus, s.Status)
}

const (
	systemdRun = "/usr/bin/systemd-run"
	systemctl  = "/usr/bin/systemctl"
	bash       = "/bin/bash"
	// unitPrefix names each update's transient unit.
	unitPrefix = "panel-update-"
	// keepRuns is how many update records and logs are kept.
	keepRuns = 10
	// maxLog is how much of the installer's output a status carries: its
	// end, where the result and any rollback are.
	maxLog = 64 << 10
)

// versionPattern is the installer's own valid_version.
var versionPattern = regexp.MustCompile(`^[0-9][0-9A-Za-z.+-]{0,63}$`)

// record is what is kept about one update, in updates/<id>.json.
type record struct {
	ID        string    `json:"id"`
	From      string    `json:"from"`
	To        string    `json:"to"`
	StartedAt time.Time `json:"startedAt"`
}

func (s *Service) dir() string { return filepath.Join(s.StateDir, "updates") }

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

// runScript runs the installer and leaves its exit code where the next
// helper (started by the update itself) can read it.
const runScript = `bash "$0" --version "$1" --yes; echo $? > "$2"`

// Update starts the installer for version in a transient unit.
func (s *Service) Update(ctx context.Context, _ rpc.Caller, p protocol.PanelUpdateParams) (protocol.PanelUpdateResult, error) {
	var out protocol.PanelUpdateResult
	if !versionPattern.MatchString(p.Version) {
		return out, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "That isn't a release version.")
	}
	if p.Version == s.Version {
		return out, rpc.Errorf(protocol.RpcErrorCodeConflict, "Panel %s is already running.", p.Version)
	}
	if s.Busy != nil && s.Busy() {
		return out, rpc.Errorf(protocol.RpcErrorCodeConflict, "A setup job is running. Update when it has finished.")
	}
	if last, ok := s.last(); ok && s.running(ctx, last) {
		return out, rpc.Errorf(protocol.RpcErrorCodeConflict, "An update to %s is already running.", last.To)
	}
	installer, err := s.installer()
	if err != nil {
		return out, rpc.Errorf(protocol.RpcErrorCodeConflict, "%v", err)
	}
	if err := os.MkdirAll(s.dir(), 0o700); err != nil {
		return out, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't keep the update's record: %v", err)
	}
	rec := record{ID: s.now().UTC().Format("20060102-150405"), From: s.Version, To: p.Version, StartedAt: s.now().UTC()}
	data, _ := json.Marshal(rec)
	if err := os.WriteFile(s.path(rec.ID, ".json"), data, 0o600); err != nil {
		return out, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't keep the update's record: %v", err)
	}
	log := s.path(rec.ID, ".log")
	res, err := s.Run(ctx, systemdRun, "--quiet", "--collect", "--unit="+unitPrefix+rec.ID,
		"--property=StandardOutput=append:"+log, "--property=StandardError=append:"+log,
		bash, "-c", runScript, installer, p.Version, s.path(rec.ID, ".exit"))
	if err != nil || res.ExitCode != 0 {
		_ = os.Remove(s.path(rec.ID, ".json"))
		detail := ""
		if err != nil {
			detail = err.Error()
		} else {
			detail = strings.TrimSpace(string(res.Stderr))
		}
		return out, rpc.Errorf(protocol.RpcErrorCodeConflict, "Couldn't start the update: %s", detail)
	}
	s.prune()
	out.ID = rec.ID
	return out, nil
}

// installer is the running release's install.sh, resolved to its real
// path: the update switches /opt/panel/current while the script still runs.
func (s *Service) installer() (string, error) {
	path, err := filepath.EvalSymlinks(filepath.Join(s.OptDir, "current", "bin", "install.sh"))
	if err != nil {
		return "", errors.New("this release has no bundled installer; update over SSH with the install command from the release page")
	}
	if !strings.HasPrefix(path, filepath.Join(s.OptDir, "releases")+string(filepath.Separator)) {
		return "", fmt.Errorf("the installer at %s isn't inside a release", path)
	}
	return path, nil
}

// Status reports the running version and the newest update's progress.
func (s *Service) Status(ctx context.Context, _ rpc.Caller, _ rpc.NoParams) (protocol.PanelUpdateStatusResult, error) {
	out := protocol.PanelUpdateStatusResult{Version: s.Version}
	rec, ok := s.last()
	if !ok {
		return out, nil
	}
	run := &protocol.PanelUpdateRun{ID: rec.ID, From: rec.From, To: rec.To, StartedAt: rec.StartedAt, Log: s.tail(rec.ID)}
	if code, ok := s.exitCode(rec.ID); ok {
		run.ExitCode = &code
	} else if s.running(ctx, rec) {
		run.Running = true
	} else {
		// The unit ended without writing a result: killed, or the server
		// restarted mid-way. The installer's own rollback decides what runs.
		failed := -1
		run.ExitCode = &failed
	}
	out.Last = run
	return out, nil
}

func (s *Service) path(id, ext string) string { return filepath.Join(s.dir(), id+ext) }

// last is the newest update record.
func (s *Service) last() (record, bool) {
	ids := s.ids()
	if len(ids) == 0 {
		return record{}, false
	}
	data, err := os.ReadFile(s.path(ids[len(ids)-1], ".json"))
	if err != nil {
		return record{}, false
	}
	var rec record
	if json.Unmarshal(data, &rec) != nil {
		return record{}, false
	}
	return rec, true
}

// idPattern is a record's name: the UTC time it started.
var idPattern = regexp.MustCompile(`^\d{8}-\d{6}$`)

// ids lists update records, oldest first.
func (s *Service) ids() []string {
	entries, err := os.ReadDir(s.dir())
	if err != nil {
		return nil
	}
	var ids []string
	for _, e := range entries {
		if id, ok := strings.CutSuffix(e.Name(), ".json"); ok && idPattern.MatchString(id) {
			ids = append(ids, id)
		}
	}
	sort.Strings(ids)
	return ids
}

func (s *Service) running(ctx context.Context, rec record) bool {
	if _, done := s.exitCode(rec.ID); done {
		return false
	}
	res, err := s.Run(ctx, systemctl, "is-active", "--quiet", unitPrefix+rec.ID+".service")
	return err == nil && res.ExitCode == 0
}

func (s *Service) exitCode(id string) (int, bool) {
	data, err := os.ReadFile(s.path(id, ".exit"))
	if err != nil {
		return 0, false
	}
	code, err := strconv.Atoi(strings.TrimSpace(string(data)))
	if err != nil {
		return 0, false
	}
	return code, true
}

// tail is the end of an update's log.
func (s *Service) tail(id string) string {
	f, err := os.Open(s.path(id, ".log"))
	if err != nil {
		return ""
	}
	defer f.Close()
	if info, err := f.Stat(); err == nil && info.Size() > maxLog {
		_, _ = f.Seek(-maxLog, io.SeekEnd)
	}
	data, _ := io.ReadAll(io.LimitReader(f, maxLog))
	return strings.ToValidUTF8(string(data), "?")
}

// prune keeps the newest keepRuns updates.
func (s *Service) prune() {
	ids := s.ids()
	for len(ids) > keepRuns {
		for _, ext := range []string{".json", ".log", ".exit"} {
			_ = os.Remove(s.path(ids[0], ext))
		}
		ids = ids[1:]
	}
}
