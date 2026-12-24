package recipes

import (
	"context"
	"errors"
	"io"
	"slices"
	"strings"
	"testing"
)

// dockerIOMachine is a server on the distribution's Docker with one
// container up and one stopped.
type dockerIOMachine struct {
	*fakeProber
}

func (dockerIOMachine) Containers(context.Context) ([]ContainerInfo, error) {
	return []ContainerInfo{{Name: "api", State: "running"}, {Name: "old", State: "exited"}}, nil
}

func newDockerIOMachine() dockerIOMachine {
	m := emptyMachine()
	for _, p := range []string{"docker.io", "containerd", "runc", "docker-compose", "docker-compose-v2"} {
		m.packages[p] = true
	}
	return dockerIOMachine{m}
}

func planSwitch(t *testing.T, probe Prober) *Plan {
	t.Helper()
	c, err := LoadCatalog()
	if err != nil {
		t.Fatal(err)
	}
	r, ok := c.Get("docker-switch")
	if !ok {
		t.Fatal("no docker-switch recipe")
	}
	plan, err := MakePlan(context.Background(), r, nil, probe)
	if err != nil {
		t.Fatal(err)
	}
	return plan
}

func TestDockerSwitchPlan(t *testing.T) {
	plan := planSwitch(t, newDockerIOMachine())
	i := slices.IndexFunc(plan.Changes, func(c Change) bool { return c.Kind == StepDockerSwitch })
	if i < 0 {
		t.Fatalf("no switch in %+v", plan.Changes)
	}
	sw := plan.Changes[i]
	if want := []string{"docker.io", "docker-compose", "docker-compose-v2", "containerd", "runc"}; !slices.Equal(sw.Packages, want) {
		t.Fatalf("removes %v, want %v", sw.Packages, want)
	}
	if !strings.Contains(sw.Summary, "Stop the 1 running container(s) (api)") {
		t.Fatalf("summary: %s", sw.Summary)
	}
	// The repository comes first, so the install can find Docker's packages.
	if plan.Changes[0].Kind != StepFileWrite || i != len(plan.Changes)-1 {
		t.Fatalf("order: %+v", plan.Changes)
	}
	if len(plan.Warnings) != 2 {
		t.Fatalf("want the downtime and docker-compose warnings, got %v", plan.Warnings)
	}
}

func TestDockerSwitchHasNothingToDoWithoutDockerIO(t *testing.T) {
	for name, pkgs := range map[string][]string{"docker-ce": {"docker-ce"}, "none": nil} {
		m := emptyMachine()
		for _, p := range pkgs {
			m.packages[p] = true
		}
		var sw *Change
		plan := planSwitch(t, m)
		for i := range plan.Changes {
			if plan.Changes[i].Kind == StepDockerSwitch {
				sw = &plan.Changes[i]
			}
		}
		if sw != nil {
			t.Fatalf("%s: planned a switch", name)
		}
	}
}

func TestListedWhen(t *testing.T) {
	c, _ := LoadCatalog()
	r, _ := c.Get("docker-switch")
	if ok, _ := Listed(context.Background(), r, emptyMachine()); ok {
		t.Fatal("listed without docker.io")
	}
	if ok, _ := Listed(context.Background(), r, newDockerIOMachine()); !ok {
		t.Fatal("not listed with docker.io")
	}
}

// failingRecorder fails a command whose words include prefix, in order,
// after letting the first skip of them succeed.
type failingRecorder struct {
	recorder
	prefix []string
	skip   int
}

func (f *failingRecorder) Run(ctx context.Context, argv []string, out io.Writer) error {
	_ = f.recorder.Run(ctx, argv, out)
	if f.prefix != nil && hasWords(argv, f.prefix) {
		if f.skip > 0 {
			f.skip--
			return nil
		}
		f.prefix = nil
		return errors.New("exit status 100")
	}
	return nil
}

// hasWords reports whether every word of want appears in argv, in order.
func hasWords(argv, want []string) bool {
	i := 0
	for _, a := range argv {
		if i < len(want) && a == want[i] {
			i++
		}
	}
	return i == len(want)
}

func switchChange() Change {
	return Change{Kind: StepDockerSwitch, Packages: []string{"docker.io", "containerd", "runc"}}
}

func TestDockerSwitchApply(t *testing.T) {
	rec := &failingRecorder{}
	a := &Applier{Exec: rec, Probe: newDockerIOMachine()}
	if _, err := a.Apply(context.Background(), switchChange(), io.Discard); err != nil {
		t.Fatal(err)
	}
	steps := [][]string{
		{"update"},
		{"install", "--download-only", "docker-ce", "docker-compose-plugin"},
		{dockerBin, "stop", "--time", dockerStopGrace, "api"},
		{"remove", "docker.io", "containerd", "runc"},
		{"install", "docker-ce", "docker-ce-cli", "containerd.io", "docker-buildx-plugin", "docker-compose-plugin"},
		{systemctl, "daemon-reload"},
		{systemctl, "restart", "containerd.service"},
		{systemctl, "stop", "docker.service", "docker.socket"},
		{systemctl, "reset-failed", "docker.service", "docker.socket"},
		{systemctl, "enable", "--now", "docker.socket", "docker.service"},
		{dockerBin, "start", "api"},
		{dockerBin, "compose", "version"},
	}
	if len(rec.argv) != len(steps) {
		t.Fatalf("ran %d commands, want %d: %v", len(rec.argv), len(steps), rec.argv)
	}
	for i, want := range steps {
		if !hasWords(rec.argv[i], want) {
			t.Fatalf("command %d: %v, want %v", i, rec.argv[i], want)
		}
	}
	if rec.files["/job/running-containers.txt"] != "api\n" {
		t.Fatalf("container list: %q", rec.files["/job/running-containers.txt"])
	}
}

func TestDockerSwitchPutsDockerIOBackWhenTheInstallFails(t *testing.T) {
	// The first match is the download, the second the install.
	rec := &failingRecorder{prefix: []string{"install", "docker-ce"}, skip: 1}
	a := &Applier{Exec: rec, Probe: newDockerIOMachine()}
	_, err := a.Apply(context.Background(), switchChange(), io.Discard)
	if err == nil || !strings.Contains(err.Error(), "docker.io is back") {
		t.Fatalf("err = %v", err)
	}
	last := rec.argv[len(rec.argv)-2:]
	if !hasWords(last[0], []string{"install", "docker.io", "containerd", "runc"}) || !hasWords(last[1], []string{dockerBin, "start", "api"}) {
		t.Fatalf("didn't put docker.io back and start api: %v", rec.argv)
	}
}

func TestDockerSwitchStopsNothingWhenTheDownloadFails(t *testing.T) {
	rec := &failingRecorder{prefix: []string{"--download-only"}}
	a := &Applier{Exec: rec, Probe: newDockerIOMachine()}
	_, err := a.Apply(context.Background(), switchChange(), io.Discard)
	if err == nil || !strings.Contains(err.Error(), "nothing was stopped") {
		t.Fatalf("err = %v", err)
	}
	for _, argv := range rec.argv {
		if hasWords(argv, []string{dockerBin, "stop"}) || hasWords(argv, []string{"remove"}) {
			t.Fatalf("changed the server after a failed download: %v", rec.argv)
		}
	}
}
