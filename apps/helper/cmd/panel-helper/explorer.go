package main

import (
	"bytes"
	"context"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"panel/helper/internal/audit"
	"panel/helper/internal/config"
	"panel/helper/internal/execx"
	"panel/helper/internal/ops/explorer"
	"panel/helper/internal/recipes"
)

const (
	// dpkgPath answers "which package installed this file" for the info panel.
	dpkgPath = "/usr/bin/dpkg"
	// dpkgTimeout: dpkg -S scans every package's file list, a second or two.
	dpkgTimeout = 5 * time.Second
	// sshdRunDir must exist for `sshd -t` (socket-activated SSH creates it
	// only on the first connection after a boot).
	sshdRunDir = "/run/sshd"
	// bytesPerMB turns the config's megabytes into bytes.
	bytesPerMB = 1 << 20
)

// newExplorer wires the file explorer to the system: config tests in a
// transient unit like the recipes' (the helper's own sandbox has /usr
// read-only and a private /tmp), dpkg for package owners, and the apps the
// Apps page lists so a change there is made as the folder's owner.
func newExplorer(stateDir string, cfg config.Config, record func(audit.Event), probe recipes.Prober) *explorer.Service {
	exec := recipes.SystemExecutor{BackupDir: filepath.Join(stateDir, "job-backups"), JobID: "files-check"}
	return &explorer.Service{
		StateDir:  stateDir,
		Audit:     record,
		UploadMax: int64(cfg.Files.UploadMaxMB) * bytesPerMB,
		KeepFree:  int64(cfg.Files.UploadKeepFreeMB) * bytesPerMB,
		Check: func(ctx context.Context, argv []string) (string, error) {
			if len(argv) > 0 && strings.HasSuffix(argv[0], "/sshd") {
				if err := exec.MakeDir(sshdRunDir, 0o755, ""); err != nil {
					return "", err
				}
			}
			var out bytes.Buffer
			err := exec.Run(ctx, argv, &out)
			return out.String(), err
		},
		Package: func(ctx context.Context, p string) string {
			res, err := execx.Run(ctx, execx.Cmd{Path: dpkgPath, Args: []string{"-S", p}, Timeout: dpkgTimeout, MaxOutput: 4096})
			if err != nil || res.ExitCode != 0 {
				return ""
			}
			return dpkgOwner(string(res.Stdout), p)
		},
		AppFolders: cachedAppFolders(probe),
	}
}

// appFoldersTTL: finding other apps reads every process, too slow for
// each info panel, and apps don't move from one click to the next.
const appFoldersTTL = 30 * time.Second

func cachedAppFolders(probe recipes.Prober) func(context.Context) ([]string, error) {
	var mu sync.Mutex
	var dirs []string
	var at time.Time
	return func(ctx context.Context) ([]string, error) {
		mu.Lock()
		defer mu.Unlock()
		if dirs != nil && time.Since(at) < appFoldersTTL {
			return dirs, nil
		}
		found, err := appFolders(ctx, probe)
		if err != nil {
			return nil, err
		}
		dirs, at = found, time.Now()
		return dirs, nil
	}
}

func appFolders(ctx context.Context, probe recipes.Prober) ([]string, error) {
	managed, err := recipes.ManagedApps(ctx, probe)
	if err != nil {
		return nil, err
	}
	dirs := []string{}
	for _, a := range managed {
		dirs = append(dirs, a.Dir())
	}
	others, err := recipes.FindOtherApps(ctx, probe, managed)
	if err != nil {
		return dirs, nil
	}
	for _, o := range others {
		dirs = append(dirs, o.Dir)
	}
	return dirs, nil
}

// dpkgOwner reads `dpkg -S` output ("nginx-common: /etc/nginx/nginx.conf",
// or "a, b: /path" for a folder several packages share) for path's line.
func dpkgOwner(out, p string) string {
	for _, line := range strings.Split(out, "\n") {
		pkgs, file, ok := strings.Cut(line, ": ")
		if ok && strings.TrimSpace(file) == p && !strings.HasPrefix(pkgs, "diversion by") {
			return strings.TrimSpace(pkgs)
		}
	}
	return ""
}
