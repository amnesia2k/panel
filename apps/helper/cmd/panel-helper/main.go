// Command panel-helper is the privileged half of Panel. It runs as root,
// listens on a Unix socket that only the panel-api user may connect to, and
// performs a fixed list of operations on the API's behalf.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"os"
	"os/signal"
	"os/user"
	"path/filepath"
	"strconv"
	"syscall"

	"panel/helper/internal/ops/system"
	"panel/helper/internal/rpc"
)

// version is set at build time with -ldflags "-X main.version=...".
var version = "dev"

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "panel-helper:", err)
		os.Exit(1)
	}
}

func run() error {
	socketPath := flag.String("socket", "/run/panel/helper.sock", "Unix socket path")
	clientUser := flag.String("client-user", "panel", "the only user allowed to connect (the panel-api user)")
	showVersion := flag.Bool("version", false, "print version and exit")
	debug := flag.Bool("debug", false, "verbose logging")
	flag.Parse()

	if *showVersion {
		fmt.Println(version)
		return nil
	}

	level := slog.LevelInfo
	if *debug {
		level = slog.LevelDebug
	}
	log := slog.New(slog.NewJSONHandler(os.Stderr, &slog.HandlerOptions{Level: level}))

	u, err := user.Lookup(*clientUser)
	if err != nil {
		return fmt.Errorf("look up client user %q: %w", *clientUser, err)
	}
	uid, err := strconv.ParseUint(u.Uid, 10, 32)
	if err != nil {
		return err
	}
	gid, err := strconv.Atoi(u.Gid)
	if err != nil {
		return err
	}

	ln, err := listen(*socketPath, gid)
	if err != nil {
		return err
	}

	srv := rpc.NewServer(rpc.NoTickets{}, log)
	// root (uid 0) may also connect, so panelctl can talk to the helper.
	srv.PeerCheck = rpc.RequirePeerUID(uint32(uid), 0)
	system.New(version).Register(srv)
	if err := srv.CheckComplete(); err != nil {
		return err
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	log.Info("panel-helper listening", "socket", *socketPath, "version", version, "client_user", *clientUser)
	err = srv.Serve(ctx, ln)
	_ = os.Remove(*socketPath)
	log.Info("panel-helper stopped")
	return err
}

// listen creates the socket with mode 0660 and group gid, so only root and
// the panel group can open it. The SO_PEERCRED check is the second layer.
func listen(path string, gid int) (net.Listener, error) {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return nil, err
	}
	// The panel group needs to traverse the directory to reach the socket.
	if err := os.Chown(dir, 0, gid); err != nil {
		return nil, err
	}
	// #nosec G302 -- directory must be traversable by the panel group.
	if err := os.Chmod(dir, 0o750); err != nil {
		return nil, err
	}
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("remove stale socket: %w", err)
	}
	ln, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	// #nosec G302 -- the panel group must be able to connect; SO_PEERCRED is the second check.
	if err := os.Chmod(path, 0o660); err != nil {
		_ = ln.Close()
		return nil, err
	}
	if err := os.Chown(path, 0, gid); err != nil {
		_ = ln.Close()
		return nil, err
	}
	return ln, nil
}
