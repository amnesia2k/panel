// Package databases is the helper's part of the Databases page: finding
// the databases on this server, creating the panel's own login on a local
// PostgreSQL, MySQL/MariaDB, Redis/Valkey or MongoDB, and running SQLite queries as the file's
// owner. The API holds the drivers and talks to the databases itself;
// the helper only does what needs root or another account.
package databases

import (
	"context"
	"io"
	"sync"

	"panel/helper/internal/audit"
	"panel/helper/internal/protocol"
	"panel/helper/internal/recipes"
	"panel/helper/internal/rpc"
)

// Service answers the databases.* methods. Every outside effect is a
// field, so tests run without a database, Docker or systemd.
type Service struct {
	// Listening and Processes are the recipe probe's: ss and /proc.
	Listening func(ctx context.Context) ([]recipes.ListeningPort, error)
	Processes func(ctx context.Context) ([]recipes.ProcessInfo, error)
	// DockerPS is `docker ps --format '{{json .}}'`'s output, or nil
	// without Docker.
	DockerPS func(ctx context.Context) ([]byte, error)
	// PanelInstalled says which engines a panel recipe installed (and
	// nobody undid).
	PanelInstalled func() map[protocol.DatabaseEngine]bool
	// Root prefixes every path read, for tests ("" on a real server).
	Root string
	// ScanRoots are where SQLite files are looked for, and the only
	// places sqliteQuery opens one. nil means DefaultScanRoots.
	ScanRoots []string

	// Query runs a read-only statement as the engine's admin and returns
	// its rows: one per line, fields split by fieldSep. db "" is the default.
	Query func(ctx context.Context, engine protocol.DatabaseAccessEngine, db, sql string) (string, error)
	// Apply runs a script that changes the server, as the engine's admin.
	Apply func(ctx context.Context, engine protocol.DatabaseAccessEngine, script string) error
	// AdminCLI feeds a script to redis-cli, valkey-cli or mongosh as the
	// engine's administrator; nil means SystemAdminCLI.
	AdminCLI func(ctx context.Context, engine protocol.DatabaseAccessEngine, port int, script string) (string, error)
	// NewPassword makes the access account's password; nil means
	// randomPassword.
	NewPassword func() (string, error)

	// RunWorker runs the SQLite worker; nil means SystemWorker.
	RunWorker func(ctx context.Context, spec WorkerSpec, stdin []byte) ([]byte, error)
	// InstallDir is the panel's current release (/opt/panel/current),
	// which carries Node and the worker.
	InstallDir string
	// LookupUser resolves a uid to its name and home; nil means os/user.
	LookupUser func(uid uint32) (name, home string, err error)

	Audit func(audit.Event)

	// DumpDir holds dumps while they're read back (root only). "" means
	// a folder in the system's temp directory, for tests.
	DumpDir string
	// RunDump runs one dump command into w; nil means SystemDump.
	RunDump func(ctx context.Context, spec DumpSpec, w io.Writer) error
	// AptPolicy is `apt-cache policy <names>`'s output; nil means
	// SystemAptPolicy.
	AptPolicy func(ctx context.Context, names []string) ([]byte, error)

	dumpOnce sync.Once
	dumpJobs *dumps
}

// Register adds the databases.* methods.
func (s *Service) Register(srv *rpc.Server) {
	rpc.Register(srv, protocol.MethodDatabasesDiscover, s.Discover)
	rpc.Register(srv, protocol.MethodDatabasesUpdates, s.Updates)
	rpc.Register(srv, protocol.MethodDatabasesAccessPreview, s.AccessPreview)
	rpc.Register(srv, protocol.MethodDatabasesAccessCreate, s.AccessCreate)
	rpc.Register(srv, protocol.MethodDatabasesAccessDrop, s.AccessDrop)
	rpc.Register(srv, protocol.MethodDatabasesSqliteQuery, s.SqliteQuery)
	rpc.Register(srv, protocol.MethodDatabasesDumpStart, s.DumpStart)
	rpc.Register(srv, protocol.MethodDatabasesDumpRead, s.DumpRead)
	rpc.Register(srv, protocol.MethodDatabasesDumpDelete, s.DumpDelete)
}

func (s *Service) record(e audit.Event) {
	if s.Audit != nil {
		s.Audit(e)
	}
}

func (s *Service) scanRoots() []string {
	if s.ScanRoots != nil {
		return s.ScanRoots
	}
	return DefaultScanRoots
}
