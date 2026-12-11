// Package audit writes the panel's audit trail. It lives in the helper, as
// root, so a compromised API can add nothing false and erase nothing true.
package audit

import (
	"encoding/json"
	"log/slog"
	"os"
	"sync"
	"time"
)

// Event is one audit line.
type Event struct {
	Time     time.Time `json:"time"`
	Action   string    `json:"action"`
	User     string    `json:"user,omitempty"`
	RemoteIP string    `json:"remoteIp,omitempty"`
	OK       bool      `json:"ok"`
	Detail   string    `json:"detail,omitempty"`
}

// Logger appends events as JSON lines to a root-only file and mirrors them to
// the process log (journald under systemd). A nil file logs to journald only.
type Logger struct {
	mu   sync.Mutex
	file *os.File
	log  *slog.Logger
	now  func() time.Time
}

// Open opens (or creates) the audit file in append-only mode, mode 0600.
func Open(path string, log *slog.Logger) (*Logger, error) {
	// #nosec G304 -- path comes from the helper's own flags, not a caller.
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0o600)
	if err != nil {
		return nil, err
	}
	return &Logger{file: f, log: log, now: time.Now}, nil
}

// New returns a Logger that only writes to log. Used in tests and dev.
func New(log *slog.Logger) *Logger {
	return &Logger{log: log, now: time.Now}
}

// Record writes one event. A failure to write the file is logged loudly but
// never blocks the action: refusing every login because the disk is full
// would lock the owner out of the tool they need to fix it.
func (l *Logger) Record(e Event) {
	if e.Time.IsZero() {
		e.Time = l.now().UTC()
	}
	// Field names are fixed so fail2ban can match "audit" lines with
	// action=login ok=false remote_ip=<ip>.
	l.log.Info("audit", "action", e.Action, "user", e.User, "remote_ip", e.RemoteIP, "ok", e.OK, "detail", e.Detail)
	if l.file == nil {
		return
	}
	line, err := json.Marshal(e)
	if err != nil {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if _, err := l.file.Write(append(line, '\n')); err != nil {
		l.log.Error("audit file write failed", "err", err)
	}
}

// Close closes the file.
func (l *Logger) Close() error {
	if l.file == nil {
		return nil
	}
	return l.file.Close()
}
