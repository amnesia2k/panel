// Package execx is the only way the helper runs programs. It never uses a
// shell: the binary must be an absolute path and arguments are passed as an
// argv slice, so user input can never be interpreted as shell syntax.
package execx

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"path/filepath"
	"time"
)

const (
	// DefaultTimeout applies when Cmd.Timeout is zero.
	DefaultTimeout = 30 * time.Second
	// DefaultMaxOutput caps captured stdout and stderr (each).
	DefaultMaxOutput = 1 << 20
)

// cleanEnv is the full environment given to child processes. Nothing is
// inherited from the helper's own environment.
var cleanEnv = []string{
	"PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
	"LANG=C.UTF-8",
	"LC_ALL=C.UTF-8",
}

// Cmd describes one program run.
type Cmd struct {
	Path      string        // absolute path to the binary
	Args      []string      // arguments, not including the program name
	Env       []string      // extra KEY=VALUE pairs added to the clean environment
	Dir       string        // working directory (optional)
	Timeout   time.Duration // 0 means DefaultTimeout
	MaxOutput int           // 0 means DefaultMaxOutput
	// Output, if set, also receives stdout and stderr as they arrive, for
	// live job logs. It must be safe for concurrent writes.
	Output io.Writer
	// Stdin, if set, is the program's whole standard input (a password for
	// chpasswd, never on the command line where ps would show it).
	Stdin []byte
}

// Result is the outcome of a run that started successfully.
type Result struct {
	Stdout    []byte
	Stderr    []byte
	ExitCode  int
	Truncated bool
}

// ErrNotAbsolute is returned when Path is not an absolute path.
var ErrNotAbsolute = errors.New("execx: program path must be absolute")

// ErrTimedOut is wrapped by Run's error when the program ran past its
// time limit, so callers can tell a slow server from a broken command.
var ErrTimedOut = errors.New("timed out")

// Run executes c and waits for it. A non-zero exit code is not an error:
// check Result.ExitCode. Errors mean the program could not run or timed out.
func Run(ctx context.Context, c Cmd) (Result, error) {
	if !filepath.IsAbs(c.Path) {
		return Result{}, ErrNotAbsolute
	}
	timeout := c.Timeout
	if timeout <= 0 {
		timeout = DefaultTimeout
	}
	max := c.MaxOutput
	if max <= 0 {
		max = DefaultMaxOutput
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	// #nosec G204 -- this wrapper is the single audited place that runs programs:
	// absolute path, argv without a shell, clean environment, timeout, capped output.
	cmd := exec.CommandContext(ctx, c.Path, c.Args...)
	cmd.Env = append(append([]string{}, cleanEnv...), c.Env...)
	cmd.Dir = c.Dir
	if c.Stdin != nil {
		cmd.Stdin = bytes.NewReader(c.Stdin)
	}
	stdout := &capped{max: max}
	stderr := &capped{max: max}
	cmd.Stdout = stdout
	cmd.Stderr = stderr
	if c.Output != nil {
		cmd.Stdout = io.MultiWriter(stdout, c.Output)
		cmd.Stderr = io.MultiWriter(stderr, c.Output)
	}
	cmd.WaitDelay = 2 * time.Second

	err := cmd.Run()
	res := Result{Stdout: stdout.buf.Bytes(), Stderr: stderr.buf.Bytes(), Truncated: stdout.truncated || stderr.truncated}
	if ctx.Err() != nil {
		return res, fmt.Errorf("execx: %s %w after %s", c.Path, ErrTimedOut, timeout)
	}
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		res.ExitCode = exitErr.ExitCode()
		return res, nil
	}
	return res, err
}

// capped is a writer that keeps at most max bytes and drops the rest.
type capped struct {
	buf       bytes.Buffer
	max       int
	truncated bool
}

func (w *capped) Write(p []byte) (int, error) {
	room := w.max - w.buf.Len()
	if room <= 0 {
		w.truncated = true
		return len(p), nil
	}
	if len(p) > room {
		w.buf.Write(p[:room])
		w.truncated = true
		return len(p), nil
	}
	return w.buf.Write(p)
}
