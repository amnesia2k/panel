package terminal

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/user"
	"strconv"
	"strings"
	"sync"
	"time"

	"panel/helper/internal/pty"
)

const (
	systemdRunBin = "/usr/bin/systemd-run"
	systemctlBin  = "/usr/bin/systemctl"
	// pamService is /etc/pam.d/panel-terminal, written by the installer:
	// limits, environment, loginuid and a logind session, as login does.
	pamService = "panel-terminal"
	termName   = "xterm-256color"
	// maxRuntime matches the panel login's absolute limit; the helper
	// ends terminals at that point itself, this only catches a helper
	// that lost track of one.
	maxRuntime = "12h"
	// stopTimeout is how long what the shell left behind has after
	// SIGTERM before systemd sends SIGKILL: the helper's KillGrace.
	stopTimeout = "5s"
	// mainPIDWait is how long to look for the shell's pid after the unit
	// started, so a later forced end can find its session.
	mainPIDWait = 3 * time.Second
	// stderrCap keeps the end of systemd-run's complaints for the audit log.
	stderrCap = 2048
)

// Spec is one shell to start.
type Spec struct {
	// Unit is the transient unit's name, without ".service".
	Unit    string
	Account Account
	Shell   string
	Dir     string
	// TTY is the slave's path, /dev/pts/N.
	TTY string
	// Env is the environment beyond what systemd builds from User=
	// (HOME, USER, LOGNAME, SHELL) and what PAM adds (XDG_RUNTIME_DIR).
	Env []string
	// HelperBin is this program, run as the account as `shell-exec`.
	HelperBin string
}

// Process is a started shell.
type Process struct {
	// Wait blocks until the unit has ended and says how.
	Wait func() error
	// KillSession sends SIGKILL to what is left of the shell's session:
	// its process group, the foreground group fg (when > 1) and every
	// process in its session. Used 5 s after a hang-up.
	KillSession func(fg int)
}

// Launcher starts a shell. The real one is SystemLauncher; tests pass a fake.
type Launcher func(spec Spec) (*Process, error)

// PTY is the helper's end of a pseudo-terminal; tests use pipes.
type PTY interface {
	io.ReadWriter
	// Resize sets the window size (SIGWINCH to the foreground group).
	Resize(cols, rows int) error
	// Foreground is the foreground process group, or an error.
	Foreground() (int, error)
	// Name is the slave's path.
	Name() string
	// GiveTo hands the slave to the account (uid, the tty group, 0620),
	// as sshd does, so programs that reopen their terminal by name work.
	GiveTo(uid uint32) error
	// Hangup closes the master: the kernel hangs the slave up and sends
	// SIGHUP to the shell's session, exactly as a dropped SSH connection.
	Hangup()
	// Close closes the helper's copy of the slave, after the shell ended.
	Close()
}

// PTYOpener opens a pseudo-terminal.
type PTYOpener func() (PTY, error)

type systemPTY struct {
	p    *pty.Pair
	once sync.Once
}

// SystemPTY opens one from /dev/ptmx.
func SystemPTY() (PTY, error) {
	p, err := pty.Open()
	if err != nil {
		return nil, err
	}
	return &systemPTY{p: p}, nil
}

func (s *systemPTY) Read(b []byte) (int, error)  { return s.p.Master.Read(b) }
func (s *systemPTY) Write(b []byte) (int, error) { return s.p.Master.Write(b) }
func (s *systemPTY) Resize(cols, rows int) error { return pty.Resize(s.p.Master, cols, rows) }
func (s *systemPTY) Foreground() (int, error)    { return pty.ForegroundGroup(s.p.Master) }
func (s *systemPTY) Name() string                { return s.p.Name }
func (s *systemPTY) Hangup()                     { s.once.Do(func() { _ = s.p.Master.Close() }) }
func (s *systemPTY) Close()                      { s.Hangup(); _ = s.p.Slave.Close() }

func (s *systemPTY) GiveTo(uid uint32) error {
	gid := -1
	if g, err := user.LookupGroup("tty"); err == nil {
		if n, err := strconv.Atoi(g.Gid); err == nil {
			gid = n
		}
	}
	if err := s.p.Slave.Chown(int(uid), gid); err != nil {
		return err
	}
	return s.p.Slave.Chmod(0o620)
}

// systemdRunArgs starts the shell in its own transient service, started
// by systemd and not by the helper, because a child of the helper would
// inherit its sandbox: NoNewPrivileges (sudo would refuse to work), a
// private /tmp, a read-only /usr and a 0077 umask. (A scope would not do
// either: it keeps the caller's mount namespace.)
//
// systemd does what login does: User= sets the uid, gid and groups
// (initgroups) and HOME, USER, LOGNAME and SHELL; PAMName= opens a PAM
// session (logind, so loginctl lists it and XDG_RUNTIME_DIR is set);
// UtmpMode=user puts it in `who`. The pty slave is the service's terminal.
//
// KillMode=control-group, because systemd refuses a unit with PAMName= and
// any other mode ("Service has PAM enabled. Kill mode must be set to
// 'control-group' or 'mixed'"): the PAM session's closing process lives in
// the unit and must outlive the shell. So when the shell ends, everything
// it started gets SIGTERM and SIGHUP, a tmux server or a setsid job too,
// and SIGKILL after stopTimeout. Work that must outlive the terminal runs
// over SSH (the guide says so). mixed would leave those programs for
// stopTimeout and then kill them anyway, with the unit stuck stopping.
func systemdRunArgs(s Spec) []string {
	args := []string{
		"--quiet", "--collect", "--wait",
		"--unit=" + s.Unit,
		"--property=User=" + s.Account.Name,
		"--property=PAMName=" + pamService,
		"--property=TTYPath=" + s.TTY,
		"--property=StandardInput=tty",
		"--property=StandardOutput=tty",
		"--property=StandardError=tty",
		"--property=TTYReset=yes",
		"--property=UtmpIdentifier=" + strings.TrimPrefix(s.TTY, "/dev/"),
		"--property=UtmpMode=user",
		"--property=WorkingDirectory=" + s.Dir,
		"--property=KillMode=control-group",
		"--property=TimeoutStopSec=" + stopTimeout,
		"--property=SendSIGHUP=yes",
		"--property=RuntimeMaxSec=" + maxRuntime,
	}
	for _, e := range s.Env {
		args = append(args, "--setenv="+e)
	}
	args = append(args, "--", s.HelperBin, "shell-exec",
		strconv.FormatUint(uint64(s.Account.UID), 10), strconv.FormatUint(uint64(s.Account.GID), 10), s.Shell)
	return args
}

// shellEnv is the environment built from scratch (never the helper's):
// PATH as login.defs says, LANG from the system locale, and a terminal
// that says it does 256 colours and truecolor (xterm.js does both).
func shellEnv(root bool) []string {
	return []string{
		"PATH=" + loginDefsPath("/etc/login.defs", root),
		"LANG=" + localeLang("/etc/default/locale"),
		"TERM=" + termName,
		"COLORTERM=truecolor",
	}
}

// tailBuffer keeps the last stderrCap bytes written to it.
type tailBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (t *tailBuffer) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.buf.Write(p)
	if t.buf.Len() > stderrCap {
		b := t.buf.Bytes()[t.buf.Len()-stderrCap:]
		t.buf = *bytes.NewBuffer(append([]byte(nil), b...))
	}
	return len(p), nil
}

func (t *tailBuffer) String() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return strings.TrimSpace(t.buf.String())
}

// SystemLauncher starts the shell with systemd-run --wait, whose exit is
// how the helper learns the shell ended.
func SystemLauncher(s Spec) (*Process, error) {
	// Not tied to the RPC call's context: the shell outlives terminal.open.
	// #nosec G204 -- fixed binary; every argument is built by systemdRunArgs
	// from checked values (an account from the system, a folder we checked).
	cmd := exec.Command(systemdRunBin, systemdRunArgs(s)...)
	cmd.Stdin, cmd.Stdout = nil, nil
	stderr := &tailBuffer{}
	cmd.Stderr = stderr
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("start systemd-run: %w", err)
	}
	var mu sync.Mutex
	var shell procID
	go func() {
		id := findMainPID(s.Unit)
		mu.Lock()
		shell = id
		mu.Unlock()
	}()
	wait := func() error {
		err := cmd.Wait()
		if err != nil {
			if msg := stderr.String(); msg != "" {
				return fmt.Errorf("%w: %s", err, msg)
			}
		}
		return err
	}
	kill := func(fg int) {
		mu.Lock()
		id := shell
		mu.Unlock()
		killSession(id, fg)
	}
	return &Process{Wait: wait, KillSession: kill}, nil
}

// procID names a process across pid reuse: its pid and start time.
type procID struct {
	pid   int
	start string
}

// findMainPID asks systemd for the unit's main process (the shell, since
// shell-exec execs it) once it is running.
func findMainPID(unit string) procID {
	deadline := time.Now().Add(mainPIDWait)
	for time.Now().Before(deadline) {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		// #nosec G204 -- fixed binary; the unit name is ours (hex id).
		out, err := exec.CommandContext(ctx, systemctlBin, "show", "--property=MainPID", "--value", unit+".service").Output()
		cancel()
		if err == nil {
			if pid, err := strconv.Atoi(strings.TrimSpace(string(out))); err == nil && pid > 1 {
				if start, ok := procStart(pid); ok {
					return procID{pid: pid, start: start}
				}
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	return procID{}
}

// procStat reads /proc/<pid>/stat: the session id (field 6) and start
// time (field 22). The command name in field 2 may hold spaces and
// parentheses, so fields are counted after its last ')'.
func procStat(pid int) (sid int, start string, ok bool) {
	data, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat") // #nosec G304 -- a /proc path built from a number
	if err != nil {
		return 0, "", false
	}
	return parseStat(string(data))
}

func parseStat(s string) (sid int, start string, ok bool) {
	i := strings.LastIndexByte(s, ')')
	if i < 0 {
		return 0, "", false
	}
	f := strings.Fields(s[i+1:])
	// After ')': state(3) ppid(4) pgrp(5) session(6) ... starttime(22).
	if len(f) < 20 {
		return 0, "", false
	}
	sid, err := strconv.Atoi(f[3])
	if err != nil {
		return 0, "", false
	}
	return sid, f[19], true
}

func procStart(pid int) (string, bool) {
	_, start, ok := procStat(pid)
	return start, ok
}
