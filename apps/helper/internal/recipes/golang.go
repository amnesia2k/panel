package recipes

import (
	"context"
	"fmt"
	"io"
	"path"
	"runtime"
	"strings"
)

// goRelease is one Go release the helper can install, with the sha256 of
// each archive as go.dev/dl publishes it. Built into the helper like
// Docker's key: nothing fetched at run time decides what is trusted.
type goRelease struct {
	SHA256 map[string]string // by GOARCH
	Size   map[string]int64
}

// goReleases are the two supported Go lines (go.dev/dl, 2026-12-22). Adding
// one is a reviewed change: copy the sha256 values from go.dev/dl/?mode=json.
var goReleases = map[string]goRelease{
	"1.27.5": {
		SHA256: map[string]string{
			"amd64": "174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91",
			"arm64": "6646f0fca41f88090aef3ebbfc2b93a80b33c329f16f8a140302809eea0ebbdb",
		},
		Size: map[string]int64{"amd64": 70771336, "arm64": 67208130},
	},
	"1.26.12": {
		SHA256: map[string]string{
			"amd64": "625e6b3f7170876645a980a9c5813c1bba8b3182ba2d06f002b8dcbb599b9f1f",
			"arm64": "f9d17b1a3568a74cf5ff519f43de64dd6b90460fb0fc875324b3df8aba991428",
		},
		Size: map[string]int64{"amd64": 67114759, "arm64": 64002990},
	},
}

// goRoot is where go.dev/doc/install puts Go; goProfile puts it on PATH
// for every login shell.
const (
	goRoot    = "/usr/local/go"
	goProfile = "/etc/profile.d/panel-go.sh"
	goPathSh  = "export PATH=\"$PATH:/usr/local/go/bin\""
)

// goArch is the server's architecture: the helper is built for it.
var goArch = runtime.GOARCH

func goURL(version string) string {
	return fmt.Sprintf("https://dl.google.com/go/go%s.linux-%s.tar.gz", version, goArch)
}

func (pl *planner) goInstall(s Step) error {
	version := pl.values[refName(s.Version)].(string)
	rel, ok := goReleases[version]
	if !ok || rel.SHA256[goArch] == "" {
		return InputErrors{{Field: refName(s.Version), Message: "Go " + version + " isn't one the panel can install on " + goArch}}
	}
	current, _, exists, err := pl.probe.ReadFile(pl.ctx, goRoot+"/VERSION")
	if err != nil {
		return err
	}
	have := ""
	if exists {
		// The first line is "go1.27.5".
		have = strings.TrimPrefix(strings.SplitN(strings.TrimSpace(string(current)), "\n", 2)[0], "go")
	}
	switch {
	case have == version:
		pl.unchanged("Go " + version + " is already installed in " + goRoot)
	case exists:
		pl.change(Change{Kind: StepGoInstall, Version: version, FromVersion: have, Path: goRoot,
			Summary: fmt.Sprintf("Replace Go %s in %s with Go %s (download checked against its built-in sha256)", have, goRoot, version)})
	default:
		if inUse, err := pl.probe.DirExists(pl.ctx, goRoot); err != nil {
			return err
		} else if inUse {
			return &BlockedError{Reason: goRoot + " exists but has no VERSION file, so it isn't a Go release the panel can replace. Move it away first."}
		}
		pl.change(Change{Kind: StepGoInstall, Version: version, Path: goRoot,
			Summary: fmt.Sprintf("Download Go %s (%d MB, checked against its built-in sha256) into %s", version, rel.Size[goArch]>>20, goRoot)})
	}
	return planWrite(pl.ctx, pl.plan, Step{Kind: StepFileWrite, Path: goProfile, Mode: "0644"},
		FileContent(pl.recipe.ID, Step{}, goPathSh), pl.probe)
}

const undoGoRemove = "go.remove"

// applyGo downloads and checks the archive, moves an older release into
// the job's folder (so undo can put it back), and unpacks the new one.
func (a *Applier) applyGo(ctx context.Context, c Change, out io.Writer) (Undo, error) {
	rel, ok := goReleases[c.Version]
	if !ok || rel.SHA256[goArch] == "" || c.Path != goRoot {
		return Undo{}, fmt.Errorf("no Go %s release for %s", c.Version, goArch)
	}
	archive, err := a.Exec.Download(ctx, goURL(c.Version), rel.SHA256[goArch], rel.Size[goArch], out)
	if err != nil {
		return Undo{}, err
	}
	defer func() { _ = a.Exec.RemoveFile(archive) }()
	undo := Undo{Kind: undoGoRemove, Path: goRoot, Summary: "Delete " + goRoot}
	if c.FromVersion != "" {
		dir, err := a.Exec.JobDir()
		if err != nil {
			return Undo{}, err
		}
		backup := path.Join(dir, "go")
		if err := a.Exec.Run(ctx, []string{mvBin, "--no-target-directory", "--", goRoot, backup}, out); err != nil {
			return Undo{}, err
		}
		undo = Undo{Kind: undoGoRemove, Path: goRoot, Backup: backup, Summary: "Put Go " + c.FromVersion + " back in " + goRoot}
	}
	// --no-same-owner: files belong to root, whatever the archive says.
	return undo, a.Exec.Run(ctx, []string{tarBin, "--no-same-owner", "-C", path.Dir(goRoot), "-xzf", archive}, out)
}

func (a *Applier) revertGo(ctx context.Context, u Undo, out io.Writer) error {
	if u.Path != goRoot {
		return fmt.Errorf("refusing to remove %q", u.Path)
	}
	if err := a.Exec.Run(ctx, []string{rmBin, "-rf", "--one-file-system", "--", goRoot}, out); err != nil {
		return err
	}
	if u.Backup == "" {
		return nil
	}
	return a.Exec.Run(ctx, []string{mvBin, "--no-target-directory", "--", u.Backup, goRoot}, out)
}
