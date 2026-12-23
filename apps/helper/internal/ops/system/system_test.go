package system

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"panel/helper/internal/execx"
	"panel/helper/internal/rpc"
)

func TestParseOSRelease(t *testing.T) {
	in := []byte("# comment\nNAME=\"Ubuntu\"\nVERSION_ID=\"24.04\"\nPRETTY_NAME=\"Ubuntu 24.04.1 LTS\"\nID=ubuntu\n\nBAD LINE\n")
	got := ParseOSRelease(in)
	if got["PRETTY_NAME"] != "Ubuntu 24.04.1 LTS" || got["ID"] != "ubuntu" || got["VERSION_ID"] != "24.04" {
		t.Fatalf("unexpected: %v", got)
	}
}

func TestRebootRequiredAndReboot(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "run"), 0o755); err != nil {
		t.Fatal(err)
	}
	s := New("test")
	s.Root = root
	if s.exists("/run/reboot-required") || len(s.rebootPackages()) != 0 {
		t.Fatal("no flag yet")
	}
	_ = os.WriteFile(filepath.Join(root, "run", "reboot-required"), []byte("*** System restart required ***\n"), 0o644)
	_ = os.WriteFile(filepath.Join(root, "run", "reboot-required.pkgs"), []byte("linux-image-6.1.0-30-amd64\nlibc6\nlibc6\n"), 0o644)
	if !s.exists("/run/reboot-required") || !slices.Equal(s.rebootPackages(), []string{"linux-image-6.1.0-30-amd64", "libc6"}) {
		t.Fatalf("packages: %v", s.rebootPackages())
	}

	var ran []string
	s.run = func(_ context.Context, path string, args ...string) (execx.Result, error) {
		ran = append([]string{path}, args...)
		return execx.Result{}, nil
	}
	res, err := s.Reboot(context.Background(), rpc.Caller{}, NoParams{})
	if err != nil || res.DelaySeconds != rebootDelay || ran[0] != "/usr/bin/systemd-run" || ran[len(ran)-1] != "reboot" {
		t.Fatalf("%v %+v %v", err, res, ran)
	}
}
