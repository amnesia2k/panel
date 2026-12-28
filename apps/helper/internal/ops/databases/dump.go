package databases

import (
	"compress/gzip"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"panel/helper/internal/audit"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

const (
	// dumpChunk is one dumpRead's worth: well inside the 1 MiB line the
	// API reads, after base64.
	dumpChunk = 512 << 10
	// maxDumpTime bounds one dump. A database that takes longer belongs
	// in a scheduled backup (v1.1), not a browser download.
	maxDumpTime = 2 * time.Hour
	// dumpKeep is how long a dump nobody finished reading stays on disk.
	dumpKeep = 2 * time.Hour
	// maxRunningDumps: a dump reads every table, so two at once is
	// already a lot for a small server.
	maxRunningDumps = 2
	// maxDumpStderr is what's kept of the tool's error output.
	maxDumpStderr = 4 << 10

	pgDumpBin      = "/usr/bin/pg_dump"
	mysqldumpBin   = "/usr/bin/mysqldump"
	mariadbDumpBin = "/usr/bin/mariadb-dump"
	sqlite3Bin     = "/usr/bin/sqlite3"
	mongodumpBin   = "/usr/bin/mongodump"
)

// mongoDumpName is a MongoDB database name mongodump is given: letters,
// digits, _ and -, so it can't read as an option or a path.
var mongoDumpName = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$`)

var dumpIDPattern = regexp.MustCompile(`^[a-f0-9]{32}$`)

// DumpSpec is one dump command. As is set for SQLite: the tool runs as
// the file's owner in its own transient unit, like the query worker.
// ToFile is set for a tool that writes to a file instead of stdout
// (redis-cli --rdb <file>): the file's path is added as the last
// argument, in a private folder made for this one dump, and its bytes
// are streamed into the gzip afterwards.
type DumpSpec struct {
	Argv   []string
	As     *WorkerSpec
	ToFile bool
}

// rdbDirPrefix names the private folders redis-cli writes its RDB file
// into; prune removes any a previous helper process left behind.
const rdbDirPrefix = "rdb-"

type dumpJob struct {
	id      string
	user    string
	file    string
	started time.Time
	cancel  context.CancelFunc

	mu      sync.Mutex
	written int64
	done    bool
	err     string
}

func (j *dumpJob) state() (written int64, done bool, errText string) {
	j.mu.Lock()
	defer j.mu.Unlock()
	return j.written, j.done, j.err
}

// countingWriter tells readers how much of the file is safe to read
// while the dump is still being written.
type countingWriter struct {
	w   io.Writer
	job *dumpJob
}

func (c countingWriter) Write(p []byte) (int, error) {
	n, err := c.w.Write(p)
	c.job.mu.Lock()
	c.job.written += int64(n)
	c.job.mu.Unlock()
	return n, err
}

// dumps holds the running and unread dumps. One per helper process; the
// files are root-only, so nothing but the helper can read them.
type dumps struct {
	mu      sync.Mutex
	jobs    map[string]*dumpJob
	cleaned bool
}

func (s *Service) dumpTable() *dumps {
	s.dumpOnce.Do(func() { s.dumpJobs = &dumps{jobs: map[string]*dumpJob{}} })
	return s.dumpJobs
}

func (s *Service) dumpDir() string {
	if s.DumpDir != "" {
		return s.DumpDir
	}
	return filepath.Join(os.TempDir(), "panel-dumps")
}

// prune drops dumps nobody finished reading, and on first use whatever
// a previous helper process left behind.
func (s *Service) prune(d *dumps, now time.Time) {
	if !d.cleaned {
		d.cleaned = true
		if entries, err := os.ReadDir(s.dumpDir()); err == nil {
			for _, e := range entries {
				switch {
				case strings.HasSuffix(e.Name(), ".gz"):
					_ = os.Remove(filepath.Join(s.dumpDir(), e.Name()))
				case e.IsDir() && strings.HasPrefix(e.Name(), rdbDirPrefix):
					_ = os.RemoveAll(filepath.Join(s.dumpDir(), e.Name()))
				}
			}
		}
	}
	for id, j := range d.jobs {
		if now.Sub(j.started) > dumpKeep+maxDumpTime {
			j.cancel()
			_ = os.Remove(j.file)
			delete(d.jobs, id)
		}
	}
}

// dumpName is a database name the tools will take as a plain name:
// nothing a command line could read as an option.
func dumpName(s string) bool {
	return safeName(s) && !strings.HasPrefix(s, "-") && len(s) <= 128
}

// pgConnName quotes a database name for pg_dump's --dbname, which would
// otherwise read "host=elsewhere" or a postgres:// URL as connection
// settings rather than a name.
func pgConnName(db string) string {
	r := strings.NewReplacer(`\`, `\\`, `'`, `\'`)
	return "dbname='" + r.Replace(db) + "'"
}

func mysqlDumpBin() string {
	if _, err := os.Stat(mariadbDumpBin); err == nil {
		return mariadbDumpBin
	}
	return mysqldumpBin
}

// dumpSpec works out the command, after checking the database exists on
// this server or the SQLite file passes the same checks as a query.
func (s *Service) dumpSpec(ctx context.Context, p protocol.DatabasesDumpStartParams) (DumpSpec, string, error) {
	switch p.Engine {
	case protocol.DatabaseDumpEngineMongodb:
		return s.mongoDumpSpec(ctx, p)
	case protocol.DatabaseDumpEngineRedis, protocol.DatabaseDumpEngineValkey:
		return s.redisDumpSpec(ctx, protocol.DatabaseAccessEngine(p.Engine))
	case protocol.DatabaseDumpEnginePostgresql, protocol.DatabaseDumpEngineMysql, protocol.DatabaseDumpEngineMariadb:
		db := ""
		if p.Database != nil {
			db = *p.Database
		}
		if !dumpName(db) {
			return DumpSpec{}, "", rpc.Errorf(protocol.RpcErrorCodeBadRequest, "Choose the database to dump.")
		}
		engine := protocol.DatabaseAccessEngine(p.Engine)
		var names []string
		var err error
		if engine == protocol.DatabaseAccessEnginePostgresql {
			names, err = s.pgDatabases(ctx)
		} else {
			names, err = s.mysqlDatabases(ctx, engine)
		}
		if err != nil {
			return DumpSpec{}, "", rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't reach %s on this server: %s", engineTitle(engine), lastLine(err.Error()))
		}
		if !slices.Contains(names, db) {
			return DumpSpec{}, "", rpc.Errorf(protocol.RpcErrorCodeNotFound, "There's no database %q on this server's %s.", db, engineTitle(engine))
		}
		if engine == protocol.DatabaseAccessEnginePostgresql {
			// Plain SQL, so the file opens in any editor and restores
			// with psql; no owner or grant lines, which would fail on a
			// server without the same roles.
			return DumpSpec{Argv: []string{runuserBin, "-u", "postgres", "--", pgDumpBin, "--no-password", "--no-owner", "--no-privileges", "--dbname=" + pgConnName(db)}}, db, nil
		}
		// --single-transaction reads a consistent copy without locking
		// InnoDB tables against the app.
		return DumpSpec{Argv: []string{mysqlDumpBin(), "--single-transaction", "--quick", "--routines", "--triggers", "--events", "--databases", db}}, db, nil
	case protocol.DatabaseDumpEngineSqlite:
		file := ""
		if p.Path != nil {
			file = *p.Path
		}
		uid, gid, err := s.checkSqlitePath(file)
		if err != nil {
			return DumpSpec{}, "", err
		}
		if _, err := os.Stat(s.Root + sqlite3Bin); err != nil {
			return DumpSpec{}, "", rpc.Errorf(protocol.RpcErrorCodeBadRequest, "Dumping a SQLite file needs the sqlite3 tool. Install it from Software (SQLite), then try again.")
		}
		name, home, err := s.lookupUser(uid)
		if err != nil {
			name, home = strconv.FormatUint(uint64(uid), 10), "/"
		}
		if home == "" {
			home = "/"
		}
		// .dump reads inside one transaction, so the copy is consistent
		// even while the app writes; -readonly can't change the file.
		return DumpSpec{
			Argv: []string{sqlite3Bin, "-readonly", file, ".dump"},
			As:   &WorkerSpec{UID: uid, GID: gid, User: name, Home: home, Dir: path.Dir(file), Timeout: maxDumpTime},
		}, strings.TrimSuffix(path.Base(file), path.Ext(file)), nil
	}
	return DumpSpec{}, "", rpc.Errorf(protocol.RpcErrorCodeBadRequest, "The panel can't dump %s databases.", p.Engine)
}

// mongoDumpSpec runs mongodump as an archive on stdout (the helper gzips
// it). Only on a MongoDB that lets a local client in without a login: the
// panel never hands mongodump a password, and has none of its own to give
// (the panel's account password lives encrypted in the API).
func (s *Service) mongoDumpSpec(ctx context.Context, p protocol.DatabasesDumpStartParams) (DumpSpec, string, error) {
	db := ""
	if p.Database != nil {
		db = *p.Database
	}
	if db != "" && !mongoDumpName.MatchString(db) {
		return DumpSpec{}, "", rpc.Errorf(protocol.RpcErrorCodeBadRequest, "That isn't a MongoDB database name the panel can dump.")
	}
	if _, err := os.Stat(s.Root + mongodumpBin); err != nil {
		return DumpSpec{}, "", rpc.Errorf(protocol.RpcErrorCodeBadRequest, "Dumping MongoDB needs mongodump (the mongodb-database-tools package). Install it, then try again.")
	}
	port := s.nosqlPort(ctx, protocol.DatabaseAccessEngineMongodb)
	// A failed probe (mongosh missing) isn't a refusal: mongodump says
	// for itself whether it was let in.
	if out, err := s.admin(ctx, protocol.DatabaseAccessEngineMongodb, port, adminLogin{}, mongoProbe); err == nil && needsPassword(out) {
		return DumpSpec{}, "", rpc.Errorf(protocol.RpcErrorCodeBadRequest,
			"MongoDB on this server asks for a login, and the panel never gives mongodump a password. Run it yourself: mongodump --archive --gzip -u <admin> --authenticationDatabase admin > backup.archive.gz")
	}
	argv := []string{mongodumpBin, "--host=127.0.0.1", "--port=" + strconv.Itoa(port), "--archive"}
	base := "mongodb"
	if db != "" {
		argv = append(argv, "--db="+db)
		base = db
	}
	return DumpSpec{Argv: argv}, base, nil
}

// redisCli is the engine's own client on this server, or the other
// name (Valkey ships redis-cli-compatible names on some systems), or "".
func (s *Service) redisCli(engine protocol.DatabaseAccessEngine) string {
	first, second := redisCliBin, valkeyCliBin
	if engine == protocol.DatabaseAccessEngineValkey {
		first, second = valkeyCliBin, redisCliBin
	}
	for _, bin := range []string{first, second} {
		if _, err := os.Stat(s.Root + bin); err == nil {
			return bin
		}
	}
	return ""
}

// redisDumpSpec has redis-cli copy the server's snapshot over the
// replication protocol (--rdb): the whole dataset, every logical
// database, read without blocking the server. It writes to a file, not
// stdout (stdout needs Redis 7's client), hence ToFile. Like MongoDB,
// only on a server that lets a local client in without a password.
func (s *Service) redisDumpSpec(ctx context.Context, engine protocol.DatabaseAccessEngine) (DumpSpec, string, error) {
	title := nosqlTitle(engine)
	bin := s.redisCli(engine)
	if bin == "" {
		return DumpSpec{}, "", rpc.Errorf(protocol.RpcErrorCodeBadRequest,
			"Dumping %s needs its command-line client on this server (redis-cli, in the redis-tools package, or valkey-cli). A %s in a Docker container keeps it in the image: docker exec <container> redis-cli --rdb /data/backup.rdb", title, title)
	}
	port := s.nosqlPort(ctx, engine)
	out, err := s.admin(ctx, engine, port, adminLogin{}, "PING\n")
	if err != nil {
		return DumpSpec{}, "", rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't reach %s on this server: %s", title, lastLine(err.Error()))
	}
	if needsPassword(out) {
		return DumpSpec{}, "", rpc.Errorf(protocol.RpcErrorCodeBadRequest,
			"%s on this server asks for a password, and the panel never gives redis-cli one. Run it yourself: redis-cli --user <admin> --askpass --rdb backup.rdb", title)
	}
	return DumpSpec{Argv: []string{bin, "-h", "127.0.0.1", "-p", strconv.Itoa(port), "--rdb"}, ToFile: true}, string(engine), nil
}

var unsafeFileChars = regexp.MustCompile(`[^A-Za-z0-9._-]+`)

// dumpFilename names the download: a SQL text dump, or a mongodump
// archive (restored with gunzip -c ... | mongorestore --archive).
func dumpFilename(base string, engine protocol.DatabaseDumpEngine, now time.Time) string {
	base = strings.Trim(unsafeFileChars.ReplaceAllString(base, "_"), "._")
	if base == "" {
		base = "database"
	}
	ext := ".sql.gz"
	switch engine {
	case protocol.DatabaseDumpEngineMongodb:
		ext = ".archive.gz"
	case protocol.DatabaseDumpEngineRedis, protocol.DatabaseDumpEngineValkey:
		// Restored by stopping the server and putting it in place as dump.rdb.
		ext = ".rdb.gz"
	}
	return base + "-" + now.UTC().Format("2006-01-02-15-04-05") + ext
}

func newDumpID() (string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

// DumpStart starts a dump in the background and answers at once: the
// helper's 30 s per call is far shorter than a big database takes.
func (s *Service) DumpStart(ctx context.Context, c rpc.Caller, p protocol.DatabasesDumpStartParams) (protocol.DatabasesDumpStartResult, error) {
	var out protocol.DatabasesDumpStartResult
	spec, base, err := s.dumpSpec(ctx, p)
	if err != nil {
		return out, err
	}
	d := s.dumpTable()
	now := time.Now()
	d.mu.Lock()
	s.prune(d, now)
	running := 0
	for _, j := range d.jobs {
		if _, done, _ := j.state(); !done {
			running++
		}
	}
	if running >= maxRunningDumps {
		d.mu.Unlock()
		return out, rpc.Errorf(protocol.RpcErrorCodeConflict, "Two dumps are already running. Wait for one to finish.")
	}
	id, err := newDumpID()
	if err != nil {
		d.mu.Unlock()
		return out, err
	}
	if err := os.MkdirAll(s.dumpDir(), 0o700); err != nil {
		d.mu.Unlock()
		return out, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't make a place for the dump: %s", err)
	}
	runCtx, cancel := context.WithTimeout(context.Background(), maxDumpTime)
	job := &dumpJob{id: id, user: c.User, file: filepath.Join(s.dumpDir(), id+".gz"), started: now, cancel: cancel}
	// O_EXCL: the id is fresh and random, so an existing file means
	// something is wrong; never write through someone else's file.
	f, err := os.OpenFile(job.file, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600) // #nosec G304 -- our own directory and a random name.
	if err != nil {
		d.mu.Unlock()
		cancel()
		return out, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't create the dump file: %s", err)
	}
	d.jobs[id] = job
	d.mu.Unlock()

	target := base
	if p.Engine == protocol.DatabaseDumpEngineSqlite && p.Path != nil {
		target = *p.Path
	}
	s.record(audit.Event{Action: "databases.dump", User: c.User, OK: true, Detail: fmt.Sprintf("%s %s", p.Engine, target)})
	go s.runDump(runCtx, job, f, spec)
	return protocol.DatabasesDumpStartResult{DumpID: id, Filename: dumpFilename(base, p.Engine, now)}, nil
}

func (s *Service) runDump(ctx context.Context, job *dumpJob, f *os.File, spec DumpSpec) {
	defer job.cancel()
	zw := gzip.NewWriter(countingWriter{w: f, job: job})
	run := s.RunDump
	if run == nil {
		run = SystemDump
	}
	var err error
	if spec.ToFile {
		err = s.dumpViaFile(ctx, run, spec, zw)
	} else {
		err = run(ctx, spec, zw)
	}
	if cerr := zw.Close(); err == nil {
		err = cerr
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	job.mu.Lock()
	job.done = true
	if err != nil {
		job.err = lastLine(err.Error())
		if job.err == "" {
			job.err = "the dump failed"
		}
	}
	job.mu.Unlock()
}

// dumpViaFile runs a tool that writes its dump to a file: into a folder
// only root can enter, made for this dump and removed straight after, so
// the uncompressed copy never outlives the run.
func (s *Service) dumpViaFile(ctx context.Context, run func(context.Context, DumpSpec, io.Writer) error, spec DumpSpec, w io.Writer) error {
	dir, err := os.MkdirTemp(s.dumpDir(), rdbDirPrefix) // 0700: MkdirTemp's own mode.
	if err != nil {
		return fmt.Errorf("couldn't make a place for the dump: %w", err)
	}
	defer func() { _ = os.RemoveAll(dir) }()
	file := filepath.Join(dir, "dump.rdb")
	spec.Argv = append(slices.Clone(spec.Argv), file)
	if err := run(ctx, spec, io.Discard); err != nil {
		return err
	}
	f, err := os.Open(file) // #nosec G304 -- our own folder, made above.
	if err != nil {
		return fmt.Errorf("the dump tool wrote no file: %w", err)
	}
	defer f.Close()
	_, err = io.Copy(w, f)
	return err
}

func (s *Service) job(c rpc.Caller, id string) (*dumpJob, error) {
	if !dumpIDPattern.MatchString(id) {
		return nil, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "That isn't a dump id.")
	}
	d := s.dumpTable()
	d.mu.Lock()
	defer d.mu.Unlock()
	j := d.jobs[id]
	// Someone else's dump reads as missing: an admin can't download a
	// dump another admin's fresh password started.
	if j == nil || j.user != c.User {
		return nil, rpc.Errorf(protocol.RpcErrorCodeNotFound, "That dump is gone. Start it again.")
	}
	return j, nil
}

func (s *Service) forget(j *dumpJob) {
	d := s.dumpTable()
	d.mu.Lock()
	delete(d.jobs, j.id)
	d.mu.Unlock()
	// Stops a dump still running, so a cancelled download doesn't keep
	// reading every table for nothing.
	j.cancel()
	_ = os.Remove(j.file)
}

// DumpRead returns the next part of the dump. Reading past the end of a
// finished dump deletes it: one download per fresh password.
func (s *Service) DumpRead(_ context.Context, c rpc.Caller, p protocol.DatabasesDumpReadParams) (protocol.DatabasesDumpReadResult, error) {
	var out protocol.DatabasesDumpReadResult
	j, err := s.job(c, p.DumpID)
	if err != nil {
		return out, err
	}
	written, done, errText := j.state()
	out.Size = int(written)
	if errText != "" {
		s.forget(j)
		out.Error = errText
		return out, nil
	}
	offset := int64(p.Offset)
	if offset > written {
		return out, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "Read past the end of the dump.")
	}
	if offset == written {
		if done {
			s.forget(j)
			out.Done = true
		}
		return out, nil
	}
	f, err := os.Open(j.file) // #nosec G304 -- our own file, from the job table.
	if err != nil {
		return out, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't read the dump: %s", err)
	}
	defer f.Close()
	buf := make([]byte, min(int64(dumpChunk), written-offset))
	n, err := f.ReadAt(buf, offset)
	if err != nil && !errors.Is(err, io.EOF) {
		return out, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't read the dump: %s", err)
	}
	out.Data = base64.StdEncoding.EncodeToString(buf[:n])
	return out, nil
}

// DumpDelete drops a dump the browser stopped downloading.
func (s *Service) DumpDelete(_ context.Context, c rpc.Caller, p protocol.DatabasesDumpDeleteParams) (rpc.Empty, error) {
	j, err := s.job(c, p.DumpID)
	if err != nil {
		return rpc.Empty{}, nil
	}
	s.forget(j)
	return rpc.Empty{}, nil
}
