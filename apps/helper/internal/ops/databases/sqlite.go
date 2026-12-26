package databases

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/user"
	"path"
	"strconv"
	"strings"
	"time"

	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

const (
	// workerScript is the worker inside the release, next to the API's
	// own compiled files (apps/api/src/workers/sqlite-worker.ts).
	workerScript = "/api/apps/api/dist/workers/sqlite-worker.js"
	// maxQueryTime stays under the helper's 30 s per call, so the answer
	// is "the query took too long", not a dropped call.
	maxQueryTime = 25 * time.Second
	// maxBusyWait is how long a query waits for an app's write lock.
	maxBusyWait = 5 * time.Second
	// maxWorkerOutput bounds one answer: 500 rows of large values fit,
	// a runaway result does not.
	maxWorkerOutput = 32 << 20
)

// WorkerSpec is one run of the SQLite worker.
type WorkerSpec struct {
	UID, GID   uint32
	User, Home string
	// Dir is the database's folder: the working directory, and where
	// SQLite writes its journal.
	Dir     string
	Argv    []string
	Timeout time.Duration
}

type workerRequest struct {
	Path          string `json:"path"`
	Sql           string `json:"sql"`
	Params        []any  `json:"params"`
	ReadOnly      bool   `json:"readOnly"`
	MaxRows       int    `json:"maxRows"`
	BusyTimeoutMs int64  `json:"busyTimeoutMs"`
}

type workerAnswer struct {
	OK          bool                     `json:"ok"`
	Error       string                   `json:"error"`
	Columns     []string                 `json:"columns"`
	Rows        [][]protocol.SqliteValue `json:"rows"`
	RowsChanged int                      `json:"rowsChanged"`
	Truncated   bool                     `json:"truncated"`
}

func badPath(msg string) error { return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%s", msg) }

// checkSqlitePath allows only a SQLite file inside the scan roots,
// reached without a symbolic link anywhere on the way, and not owned by
// root. The worker runs as the file's owner, so a root-owned file would
// mean running the worker as root: never.
func (s *Service) checkSqlitePath(p string) (uid, gid uint32, err error) {
	if !strings.HasPrefix(p, "/") || path.Clean(p) != p {
		return 0, 0, badPath("Give the database file's full path.")
	}
	inside := false
	for _, root := range s.scanRoots() {
		if strings.HasPrefix(p, root+"/") {
			inside = true
		}
	}
	if !inside {
		return 0, 0, badPath("The panel opens SQLite files in " + strings.Join(s.scanRoots(), ", ") + " only.")
	}
	cur := ""
	for _, part := range strings.Split(p[1:], "/") {
		cur += "/" + part
		fi, err := os.Lstat(s.Root + cur)
		if err != nil {
			return 0, 0, rpc.Errorf(protocol.RpcErrorCodeNotFound, "%s doesn't exist.", p)
		}
		if fi.Mode()&os.ModeSymlink != 0 {
			return 0, 0, badPath("The path goes through a symbolic link (" + cur + "). Open the file at its real path.")
		}
	}
	fi, err := os.Lstat(s.Root + p)
	if err != nil || !fi.Mode().IsRegular() {
		return 0, 0, badPath(p + " isn't a regular file.")
	}
	uid, ok := s.sqliteFile(s.Root + p)
	if !ok {
		return 0, 0, badPath(p + " isn't a SQLite database.")
	}
	if uid == 0 {
		return 0, 0, badPath("Files owned by root aren't opened: the query would have to run as root.")
	}
	return uid, fileGID(fi), nil
}

func (s *Service) lookupUser(uid uint32) (string, string, error) {
	if s.LookupUser != nil {
		return s.LookupUser(uid)
	}
	u, err := user.LookupId(strconv.FormatUint(uint64(uid), 10))
	if err != nil {
		return "", "", err
	}
	return u.Username, u.HomeDir, nil
}

// SqliteQuery runs one statement on a SQLite file, as the file's owner.
// A viewer's query always opens the file read-only, whatever the API
// asked: the helper doesn't rely on the API to enforce roles.
func (s *Service) SqliteQuery(ctx context.Context, c rpc.Caller, p protocol.DatabasesSqliteQueryParams) (protocol.DatabasesSqliteQueryResult, error) {
	var out protocol.DatabasesSqliteQueryResult
	uid, gid, err := s.checkSqlitePath(p.Path)
	if err != nil {
		return out, err
	}
	name, home, err := s.lookupUser(uid)
	if err != nil {
		name, home = strconv.FormatUint(uint64(uid), 10), "/"
	}
	if home == "" {
		home = "/"
	}
	timeout := min(time.Duration(p.TimeoutMs)*time.Millisecond, maxQueryTime)
	req := workerRequest{
		Path: p.Path, Sql: p.Sql, Params: p.Params, ReadOnly: p.ReadOnly || c.Role != protocol.RoleAdmin,
		MaxRows: p.MaxRows, BusyTimeoutMs: min(timeout, maxBusyWait).Milliseconds(),
	}
	if req.Params == nil {
		req.Params = []any{}
	}
	stdin, err := json.Marshal(req)
	if err != nil {
		return out, err
	}
	run := s.RunWorker
	if run == nil {
		run = SystemWorker
	}
	raw, err := run(ctx, WorkerSpec{
		UID: uid, GID: gid, User: name, Home: home, Dir: path.Dir(p.Path), Timeout: timeout,
		Argv: []string{s.InstallDir + "/runtime/node/bin/node", "--disable-warning=ExperimentalWarning", s.InstallDir + workerScript},
	}, stdin)
	if errors.Is(err, ErrWorkerTimeout) {
		return out, rpc.Errorf(protocol.RpcErrorCodeTimeout, "The query took longer than %s and was stopped.", timeout)
	}
	if err != nil {
		return out, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't run the query: %s", lastLine(err.Error()))
	}
	var ans workerAnswer
	if err := json.Unmarshal(raw, &ans); err != nil {
		return out, rpc.Errorf(protocol.RpcErrorCodeInternal, "The query's answer was cut off or unreadable.")
	}
	if !ans.OK {
		return out, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "SQLite: %s", ans.Error)
	}
	if ans.Columns == nil {
		ans.Columns = []string{}
	}
	if ans.Rows == nil {
		ans.Rows = [][]protocol.SqliteValue{}
	}
	return protocol.DatabasesSqliteQueryResult{Columns: ans.Columns, Rows: ans.Rows, RowsChanged: ans.RowsChanged, Truncated: ans.Truncated}, nil
}
