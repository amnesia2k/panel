package lsp

import (
	"context"
	"fmt"
	"io"
	"os/exec"
	"strconv"
	"sync"
	"time"
)

const (
	systemdRunBin = "/usr/bin/systemd-run"
	systemctlBin  = "/usr/bin/systemctl"
	// stopGrace is how long a stopped unit gets before its systemd-run
	// client is killed too.
	stopGrace = 5 * time.Second
	// maxRuntime ends a server nobody stopped (a helper that crashed and
	// lost track of it): a working day is longer than any editing session.
	maxRuntime = "12h"
	// tasksMax bounds the processes one server may start: node, tsserver
	// and its typings installer, with room for worker threads.
	tasksMax = "64"
)

// memoryMax per server, for the whole unit (tsserver runs as a child of
// typescript-language-server, in the same cgroup). The TODO measured
// 300-800 MB per server on a large project; above that something is wrong.
var memoryMax = map[string]string{"typescript": "1536M", "eslint": "768M"}

// Spec is one language server to start.
type Spec struct {
	// Unit is the transient systemd unit's name, without ".service".
	Unit string
	UID  uint32
	GID  uint32
	User string
	Home string
	// Dir is the working directory: the app's folder.
	Dir string
	// Argv is the node binary, the server script and its arguments.
	Argv      []string
	MemoryMax string
}

// Process is a started server: its stdio, and how to end it.
type Process struct {
	In  io.WriteCloser
	Out io.Reader
	// Err is the server's standard error, for the reason it stopped.
	Err io.Reader
	// Wait blocks until the process has exited.
	Wait func() error
	// Stop ends it without waiting; safe to call more than once.
	Stop func()
}

// Launcher starts a server. The real one is SystemLauncher; tests pass a
// fake that answers over pipes.
type Launcher func(spec Spec) (*Process, error)

// systemdRunArgs runs the server in its own transient unit, as the folder's
// owner and never root, with a memory cap: systemd-run is how the helper
// starts anything outside its own sandbox (ProtectSystem=yes), and the
// unit's cgroup holds tsserver and every worker it forks under one limit.
// --pipe keeps stdin and stdout attached for the LSP stream.
func systemdRunArgs(s Spec) []string {
	args := []string{
		"--quiet", "--collect", "--pipe", "--wait",
		"--unit=" + s.Unit,
		"--uid=" + strconv.FormatUint(uint64(s.UID), 10),
		"--gid=" + strconv.FormatUint(uint64(s.GID), 10),
		"--working-directory=" + s.Dir,
		"--property=MemoryMax=" + s.MemoryMax,
		"--property=MemorySwapMax=0",
		"--property=TasksMax=" + tasksMax,
		"--property=RuntimeMaxSec=" + maxRuntime,
		"--property=NoNewPrivileges=yes",
		"--setenv=HOME=" + s.Home,
		"--setenv=USER=" + s.User,
		"--setenv=PATH=/usr/local/bin:/usr/bin:/bin",
		"--setenv=LANG=C.UTF-8",
		"--",
	}
	return append(args, s.Argv...)
}

// SystemLauncher starts a server with systemd-run.
func SystemLauncher(s Spec) (*Process, error) {
	// Not tied to the RPC call's context: the server outlives lsp.start.
	// #nosec G204 -- fixed binary; every argument is built by systemdRunArgs
	// from checked values (a folder the panel shows, its owner's ids).
	cmd := exec.Command(systemdRunBin, systemdRunArgs(s)...)
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	errOut, err := cmd.StderrPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("start systemd-run: %w", err)
	}
	done := make(chan struct{})
	wait := func() error {
		err := cmd.Wait()
		close(done)
		return err
	}
	var once sync.Once
	stop := func() {
		once.Do(func() {
			_ = in.Close()
			// In the background: the caller holds the service's lock.
			go func() {
				ctx, cancel := context.WithTimeout(context.Background(), stopGrace)
				defer cancel()
				// #nosec G204 -- fixed binary; the unit name is ours (hex id).
				_ = exec.CommandContext(ctx, systemctlBin, "stop", "--no-block", s.Unit+".service").Run()
				select {
				case <-done:
				case <-time.After(stopGrace):
					_ = cmd.Process.Kill()
				}
			}()
		})
	}
	return &Process{In: in, Out: out, Err: errOut, Wait: wait, Stop: stop}, nil
}
