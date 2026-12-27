package databases

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"

	"panel/helper/internal/execx"
	"panel/helper/internal/protocol"
)

const (
	systemdRunBin = "/usr/bin/systemd-run"
	runuserBin    = "/usr/sbin/runuser"
	psqlBin       = "/usr/bin/psql"
	mariadbBin    = "/usr/bin/mariadb"
	mysqlBin      = "/usr/bin/mysql"
	// adminQueryTimeout bounds one catalog query; they are all small.
	adminQueryTimeout = 15 * time.Second
	// maxAdminOutput: a server with thousands of schemas still fits.
	maxAdminOutput = 4 << 20
	// workerMemoryMax bounds the SQLite worker: Node plus one page of
	// rows. A query that needs more is not one for the panel.
	workerMemoryMax = "512M"
)

// ErrWorkerTimeout means the worker ran out of time and was stopped.
var ErrWorkerTimeout = errors.New("the SQLite worker timed out")

// mysqlClient is the engine's command-line client. MariaDB before 10.4
// ships only the mysql name.
func mysqlClient(engine protocol.DatabaseAccessEngine) string {
	if engine == protocol.DatabaseAccessEngineMariadb {
		if _, err := os.Stat(mariadbBin); err == nil {
			return mariadbBin
		}
	}
	return mysqlBin
}

// SystemQuery runs a read-only catalog query as the engine's
// administrator, the way the recipes' probe does: psql as postgres over
// its socket (peer login), and the MySQL/MariaDB client as root over the
// socket (unix_socket login on Debian and Ubuntu). Nothing is changed, so
// it runs in the helper's own sandbox.
func SystemQuery(ctx context.Context, engine protocol.DatabaseAccessEngine, db, sql string) (string, error) {
	var cmd execx.Cmd
	if engine == protocol.DatabaseAccessEnginePostgresql {
		if db == "" {
			db = "postgres"
		}
		cmd = execx.Cmd{Path: runuserBin, Args: []string{"-u", "postgres", "--", psqlBin, "-XtAq", "-F", fieldSep, "-v", "ON_ERROR_STOP=1", "-d", db, "-c", sql}}
	} else {
		args := []string{"-NB", "-e", sql}
		if db != "" {
			args = append(args, db)
		}
		cmd = execx.Cmd{Path: mysqlClient(engine), Args: args}
	}
	cmd.Dir, cmd.Timeout, cmd.MaxOutput = "/", adminQueryTimeout, maxAdminOutput
	res, err := execx.Run(ctx, cmd)
	if err != nil {
		return "", err
	}
	if res.ExitCode != 0 {
		return "", fmt.Errorf("exit %d: %s", res.ExitCode, strings.TrimSpace(string(res.Stderr)))
	}
	return string(res.Stdout), nil
}

// Executor is the part of recipes.SystemExecutor that Apply needs: it
// runs commands in a transient unit, outside the helper's read-only view
// of the system.
type Executor interface {
	RunInput(ctx context.Context, argv []string, stdin []byte, out io.Writer) error
	RunAs(ctx context.Context, account string, argv []string, stdin []byte, out io.Writer) error
}

// SystemApply returns an Apply that feeds the script on stdin, never on
// the command line where ps would show it. The output is dropped: psql
// echoes nothing with -q, and the result is the exit status.
func SystemApply(exec Executor) func(ctx context.Context, engine protocol.DatabaseAccessEngine, script string) error {
	return func(ctx context.Context, engine protocol.DatabaseAccessEngine, script string) error {
		if engine == protocol.DatabaseAccessEnginePostgresql {
			return exec.RunAs(ctx, "postgres", []string{psqlBin, "-X", "-q", "-v", "ON_ERROR_STOP=1", "-d", "postgres"}, []byte(script), io.Discard)
		}
		return exec.RunInput(ctx, []string{mysqlClient(engine)}, []byte(script), io.Discard)
	}
}

// workerArgs runs the worker as the file's owner in its own transient
// unit (systemd-run is how the helper starts anything outside its
// sandbox): no network, a private /tmp, the system read-only, a memory
// and process cap, and RuntimeMaxSec so systemd stops it even if the
// helper is gone.
func workerArgs(s WorkerSpec) []string {
	secs := int(s.Timeout/time.Second) + 1
	args := []string{
		"--quiet", "--collect", "--pipe", "--wait", "--service-type=exec",
		"--uid=" + strconv.FormatUint(uint64(s.UID), 10),
		"--gid=" + strconv.FormatUint(uint64(s.GID), 10),
		"--working-directory=" + s.Dir,
		"--property=MemoryMax=" + workerMemoryMax,
		"--property=MemorySwapMax=0",
		"--property=TasksMax=16",
		"--property=RuntimeMaxSec=" + strconv.Itoa(secs),
		"--property=NoNewPrivileges=yes",
		"--property=PrivateNetwork=yes",
		"--property=PrivateTmp=yes",
		"--property=ProtectSystem=full",
		"--setenv=HOME=" + s.Home,
		"--setenv=USER=" + s.User,
		"--setenv=PATH=/usr/local/bin:/usr/bin:/bin",
		"--setenv=LANG=C.UTF-8",
		"--",
	}
	return append(args, s.Argv...)
}

// SystemWorker runs the worker with systemd-run and returns its stdout.
func SystemWorker(ctx context.Context, s WorkerSpec, stdin []byte) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, s.Timeout)
	defer cancel()
	res, err := execx.Run(ctx, execx.Cmd{
		Path: systemdRunBin, Args: workerArgs(s), Dir: "/", Stdin: stdin,
		Timeout: s.Timeout + time.Second, MaxOutput: maxWorkerOutput,
	})
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return nil, ErrWorkerTimeout
	}
	if err != nil {
		return nil, err
	}
	if res.Truncated {
		return nil, errors.New("the answer was larger than the panel accepts; ask for fewer rows")
	}
	if res.ExitCode != 0 {
		return nil, fmt.Errorf("the worker exited with code %d: %s", res.ExitCode, strings.TrimSpace(string(res.Stderr)))
	}
	return res.Stdout, nil
}

const (
	dockerBin    = "/usr/bin/docker"
	dockerSocket = "/var/run/docker.sock"
)

// SystemDockerPS lists containers, or nothing when Docker isn't there.
func SystemDockerPS(ctx context.Context) ([]byte, error) {
	if _, err := os.Stat(dockerSocket); err != nil {
		return nil, nil
	}
	res, err := execx.Run(ctx, execx.Cmd{Path: dockerBin, Args: []string{"ps", "--no-trunc", "--format", "{{json .}}"}, Dir: "/", Timeout: 10 * time.Second, MaxOutput: maxAdminOutput})
	if err != nil {
		return nil, err
	}
	return res.Stdout, nil
}

// SystemDump runs a dump tool with its output going straight into w (the
// gzip file), never through memory: a dump can be gigabytes. PostgreSQL
// and MySQL/MariaDB tools only read, so they run in the helper's own
// sandbox like SystemQuery; sqlite3 runs as the file's owner in a
// transient unit, like the query worker.
func SystemDump(ctx context.Context, spec DumpSpec, w io.Writer) error {
	argv := spec.Argv
	if spec.As != nil {
		as := *spec.As
		as.Argv = spec.Argv
		argv = append([]string{systemdRunBin}, workerArgs(as)...)
	}
	// #nosec G204 -- argv is built by dumpSpec from fixed tool paths and a
	// checked database name or path, never passed through a shell.
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	cmd.Dir = "/"
	cmd.Stdout = w
	stderr := &tailBuffer{max: maxDumpStderr}
	cmd.Stderr = stderr
	if err := cmd.Run(); err != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return fmt.Errorf("the dump took longer than %s and was stopped", maxDumpTime)
		}
		if msg := strings.TrimSpace(stderr.String()); msg != "" {
			return errors.New(msg)
		}
		return err
	}
	return nil
}

// tailBuffer keeps the last max bytes written: a failing dump tool's
// final lines say why.
type tailBuffer struct {
	max int
	buf []byte
}

func (t *tailBuffer) Write(p []byte) (int, error) {
	t.buf = append(t.buf, p...)
	if len(t.buf) > t.max {
		t.buf = t.buf[len(t.buf)-t.max:]
	}
	return len(p), nil
}

func (t *tailBuffer) String() string { return string(t.buf) }
