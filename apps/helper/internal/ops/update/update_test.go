package update

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"panel/helper/internal/execx"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// fixture is an installed release with its installer, and a recorder for
// the commands the service runs.
func fixture(t *testing.T) (*Service, *[][]string) {
	t.Helper()
	opt := t.TempDir()
	bin := filepath.Join(opt, "releases", "0.2.0", "bin")
	if err := os.MkdirAll(bin, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bin, "install.sh"), []byte("#!/bin/bash\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(opt, "releases", "0.2.0"), filepath.Join(opt, "current")); err != nil {
		t.Skip("symlinks unavailable here")
	}
	var ran [][]string
	now := time.Date(2026, 12, 24, 16, 0, 0, 0, time.UTC)
	s := &Service{
		Version: "0.2.0", StateDir: t.TempDir(), OptDir: opt, Busy: func() bool { return false },
		Now: func() time.Time { return now },
		Run: func(_ context.Context, path string, args ...string) (execx.Result, error) {
			ran = append(ran, append([]string{path}, args...))
			if path == systemctl {
				return execx.Result{ExitCode: 0}, nil // the unit is active
			}
			return execx.Result{}, nil
		},
	}
	return s, &ran
}

func TestUpdateRunsTheBundledInstallerInItsOwnUnit(t *testing.T) {
	s, ran := fixture(t)
	ctx := context.Background()
	res, err := s.Update(ctx, rpc.Caller{}, protocol.PanelUpdateParams{Version: "0.3.0"})
	if err != nil || res.ID != "20261224-160000" {
		t.Fatalf("%+v %v", res, err)
	}
	cmd := (*ran)[len(*ran)-1]
	if cmd[0] != systemdRun || !slices.Contains(cmd, "--unit=panel-update-20261224-160000") || !slices.Contains(cmd, "0.3.0") {
		t.Fatalf("%q", cmd)
	}
	if !slices.ContainsFunc(cmd, func(a string) bool {
		return strings.HasSuffix(a, filepath.Join("releases", "0.2.0", "bin", "install.sh"))
	}) {
		t.Fatalf("installer not resolved to its release: %q", cmd)
	}

	st, err := s.Status(ctx, rpc.Caller{}, rpc.NoParams{})
	if err != nil || st.Last == nil || !st.Last.Running || st.Last.To != "0.3.0" {
		t.Fatalf("while running: %+v %v", st.Last, err)
	}
	if _, err := s.Update(ctx, rpc.Caller{}, protocol.PanelUpdateParams{Version: "0.3.1"}); err == nil {
		t.Fatal("a second update started while one runs")
	}

	_ = os.WriteFile(s.path(res.ID, ".log"), []byte("==> Upgrading\nPanel 0.3.0 is running\n"), 0o600)
	_ = os.WriteFile(s.path(res.ID, ".exit"), []byte("0\n"), 0o600)
	st, _ = s.Status(ctx, rpc.Caller{}, rpc.NoParams{})
	if st.Last.Running || st.Last.ExitCode == nil || *st.Last.ExitCode != 0 || !strings.Contains(st.Last.Log, "0.3.0 is running") {
		t.Fatalf("finished: %+v", st.Last)
	}
}

func TestUpdateRefuses(t *testing.T) {
	s, _ := fixture(t)
	ctx := context.Background()
	for name, v := range map[string]string{"same version": "0.2.0", "not a version": "../../x", "option": "--repair"} {
		if _, err := s.Update(ctx, rpc.Caller{}, protocol.PanelUpdateParams{Version: v}); err == nil {
			t.Errorf("%s: started", name)
		}
	}
	s.Busy = func() bool { return true }
	if _, err := s.Update(ctx, rpc.Caller{}, protocol.PanelUpdateParams{Version: "0.3.0"}); err == nil {
		t.Error("started during a job")
	}
}

func TestStatusWithoutUpdates(t *testing.T) {
	s, _ := fixture(t)
	st, err := s.Status(context.Background(), rpc.Caller{}, rpc.NoParams{})
	if err != nil || st.Version != "0.2.0" || st.Last != nil {
		t.Fatalf("%+v %v", st, err)
	}
}
