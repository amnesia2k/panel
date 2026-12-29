package main

import (
	"bytes"
	"context"
	"path/filepath"
	"slices"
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
	apps := cachedFor(appFoldersTTL, func(ctx context.Context) ([]appInfo, error) { return findApps(ctx, probe) })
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
		AppFolders: func(ctx context.Context) ([]string, error) {
			found, err := apps(ctx)
			return appDirs(found), err
		},
		Sites: cachedFor(sitesTTL, func(ctx context.Context) ([]explorer.SiteUse, error) {
			return siteUses(ctx, probe, apps)
		}),
	}
}

// appFoldersTTL: finding other apps reads every process, too slow for
// each info panel, and apps don't move from one click to the next.
const appFoldersTTL = 30 * time.Second

// sitesTTL: reading every Nginx file for each click is wasted work, and a
// site made on the Sites page shows here within this long.
const sitesTTL = 30 * time.Second

// cachedFor runs find at most once per ttl; an error isn't kept, so the
// next call tries again.
func cachedFor[T any](ttl time.Duration, find func(context.Context) (T, error)) func(context.Context) (T, error) {
	var mu sync.Mutex
	var found T
	var at time.Time
	return func(ctx context.Context) (T, error) {
		mu.Lock()
		defer mu.Unlock()
		if !at.IsZero() && time.Since(at) < ttl {
			return found, nil
		}
		next, err := find(ctx)
		if err != nil {
			return next, err
		}
		found, at = next, time.Now()
		return found, nil
	}
}

// appInfo is an app folder and the ports its app listens on.
type appInfo struct {
	dir   string
	ports []int
}

func appDirs(apps []appInfo) []string {
	dirs := []string{}
	for _, a := range apps {
		dirs = append(dirs, a.dir)
	}
	return dirs
}

func findApps(ctx context.Context, probe recipes.Prober) ([]appInfo, error) {
	managed, err := recipes.ManagedApps(ctx, probe)
	if err != nil {
		return nil, err
	}
	found := []appInfo{}
	for _, a := range managed {
		found = append(found, appInfo{dir: a.Dir(), ports: []int{a.Port}})
	}
	others, err := recipes.FindOtherApps(ctx, probe, managed)
	if err != nil {
		return found, nil
	}
	for _, o := range others {
		found = append(found, appInfo{dir: o.Dir, ports: o.Ports})
	}
	return found, nil
}

// siteUses reads the Sites page's list and ties each site to the folders
// it serves and the app folders whose ports it forwards to.
func siteUses(ctx context.Context, probe recipes.Prober, apps func(context.Context) ([]appInfo, error)) ([]explorer.SiteUse, error) {
	_, files, err := recipes.ListSites(ctx, probe)
	if err != nil {
		return nil, err
	}
	known, _ := apps(ctx) // without apps, sites still name the folders they serve
	out := []explorer.SiteUse{}
	for _, f := range files {
		use := explorer.SiteUse{Name: siteName(f), File: realOr(f.File), Enabled: f.Enabled}
		for _, root := range f.Roots {
			use.Roots = append(use.Roots, realOr(root))
		}
		for _, a := range known {
			if slices.ContainsFunc(a.ports, func(p int) bool { return slices.Contains(f.Ports, p) }) {
				use.Apps = append(use.Apps, a.dir)
			}
		}
		out = append(out, use)
	}
	return out, nil
}

// siteName is what the Sites page calls a site: its first server name, or
// its file's name for a catch-all ("default").
func siteName(f recipes.SiteFile) string {
	for _, n := range f.Names {
		if n != "_" && n != "" {
			return n
		}
	}
	return filepath.Base(f.File)
}

// realOr resolves links, so a path the explorer reports after links
// (/var/www/html, really /srv/html) matches; p as it is when it can't.
func realOr(p string) string {
	if real, err := filepath.EvalSymlinks(p); err == nil {
		return real
	}
	return p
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
