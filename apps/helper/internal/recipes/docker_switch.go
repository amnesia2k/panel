package recipes

import (
	"context"
	"fmt"
	"io"
	"path"
	"slices"
	"strings"
)

// distroDocker is every package of the distribution's Docker that Docker's
// own packages conflict with. containerd and runc go too: containerd.io
// ships its own and refuses to install beside them. docker-cli is Debian
// 13's split of the client out of docker.io.
var distroDocker = []string{
	"docker.io", "docker-cli", "docker-compose", "docker-compose-v2", "docker-buildx",
	"docker-doc", "podman-docker", "containerd", "runc",
}

// dockerCE is what the docker recipe installs, from Docker's repository.
var dockerCE = []string{"docker-ce", "docker-ce-cli", "containerd.io", "docker-buildx-plugin", "docker-compose-plugin"}

// dockerStopGrace is how long each container gets to shut down cleanly
// before Docker kills it: long enough for an API to finish its requests and
// close its database connections, as `docker stop`'s 10 s often isn't.
const dockerStopGrace = "30"

// dockerSwitch plans the move from docker.io to Docker's own packages. On a
// server without docker.io there is nothing to switch: the recipe is hidden
// from the catalog there (listed_when), so done is the honest state.
func (pl *planner) dockerSwitch() error {
	installed, err := pl.packages()
	if err != nil {
		return err
	}
	if !installed["docker.io"] {
		if installed["docker-ce"] {
			pl.unchanged("Docker already comes from Docker's own packages")
		} else {
			pl.unchanged("docker.io isn't installed, so there is nothing to switch")
		}
		return nil
	}
	remove := slices.DeleteFunc(slices.Clone(distroDocker), func(p string) bool { return !installed[p] })
	running, err := runningContainers(pl.ctx, pl.probe)
	if err != nil {
		return err
	}
	stop := "No containers are running, so nothing stops"
	if len(running) > 0 {
		stop = fmt.Sprintf("Stop the %d running container(s) (%s)", len(running), strings.Join(running, ", "))
	}
	pl.change(Change{Kind: StepDockerSwitch, Packages: remove, Summary: stop +
		", remove " + strings.Join(remove, ", ") +
		", install Docker Engine and Compose from Docker's repository, then start the same containers again. " +
		"Images, volumes, networks and /etc/docker stay as they are"})
	if len(running) > 0 {
		pl.warn("Your containers are down while Docker is swapped, usually a minute or two. Pick a quiet time.")
	}
	if installed["docker-compose"] {
		pl.warn("The old docker-compose command (with a dash) goes away. Use docker compose (with a space) in scripts and cron jobs.")
	}
	return nil
}

// runningContainers names the containers that are up right now.
func runningContainers(ctx context.Context, probe Prober) ([]string, error) {
	all, err := probe.Containers(ctx)
	if err != nil {
		return nil, err
	}
	var names []string
	for _, c := range all {
		if c.State == "running" && c.Name != "" {
			names = append(names, c.Name)
		}
	}
	return names, nil
}

// applyDockerSwitch swaps docker.io for Docker's packages. It reads which
// containers run at apply time, not plan time, and writes them down first,
// so whatever happens they can be started again by hand. If Docker's
// packages fail to install, it puts docker.io back and starts the
// containers again before reporting the failure: a server is never left
// without Docker. The packages are downloaded before anything stops, so a
// slow or failing mirror costs no downtime: in a test against a flaky
// connection, downloading after the stop kept a container down 5 minutes.
func (a *Applier) applyDockerSwitch(ctx context.Context, c Change, out io.Writer) (Undo, error) {
	undo := Undo{Kind: undoNone, Summary: "Nothing to undo here: the switch either finished or put docker.io back itself"}
	running, err := runningContainers(ctx, a.Probe)
	if err != nil {
		return undo, fmt.Errorf("list the running containers: %w", err)
	}
	// Always refresh: Docker's repository was only just added.
	a.listsUpdated = false
	if err := a.updateLists(ctx, out); err != nil {
		return undo, err
	}
	_, _ = fmt.Fprintln(out, "Downloading Docker's packages first, while everything still runs...")
	if err := a.Exec.Run(ctx, aptArgs("install", append([]string{"--download-only"}, dockerCE...)...), out); err != nil {
		return undo, fmt.Errorf("download Docker's packages (nothing was stopped or changed): %w", err)
	}
	if err := a.saveContainerList(running, out); err != nil {
		return undo, err
	}
	if len(running) > 0 {
		_, _ = fmt.Fprintf(out, "Stopping %s (up to %s s each)...\n", strings.Join(running, ", "), dockerStopGrace)
		if err := a.Exec.Run(ctx, append([]string{dockerBin, "stop", "--time", dockerStopGrace}, running...), out); err != nil {
			a.startContainers(ctx, running, out)
			return undo, fmt.Errorf("stop the containers: %w", err)
		}
	}
	// remove, not purge: /etc/docker and /var/lib/docker (images,
	// volumes, containers) stay for Docker's packages to pick up.
	if err := a.Exec.Run(ctx, aptArgs("remove", c.Packages...), out); err != nil {
		a.startContainers(ctx, running, out)
		return undo, fmt.Errorf("remove docker.io: %w", err)
	}
	if err := a.Exec.Run(ctx, aptArgs("install", dockerCE...), out); err != nil {
		_, _ = fmt.Fprintln(out, "Docker's packages didn't install. Putting docker.io back...")
		if back := a.Exec.Run(ctx, aptArgs("install", c.Packages...), out); back != nil {
			return undo, fmt.Errorf("install Docker's packages: %w; putting docker.io back failed too (%v): run sudo apt-get install %s",
				err, back, strings.Join(c.Packages, " "))
		}
		a.startContainers(ctx, running, out)
		return undo, fmt.Errorf("install Docker's packages: %w (docker.io is back and the containers were started again)", err)
	}
	// From here Docker's packages are in, so nothing below fails the job:
	// a failed job rolls back its earlier steps, and that would delete
	// Docker's repository from under the Docker that now needs it.
	if err := a.restartDocker(ctx, out); err != nil {
		_, _ = fmt.Fprintf(out, "ACTION NEEDED: Docker is installed but didn't start (%v). Check sudo journalctl -u docker, then sudo systemctl start docker.socket docker.service.\n", err)
	}
	if failed := a.startContainers(ctx, running, out); len(failed) > 0 {
		_, _ = fmt.Fprintf(out, "ACTION NEEDED: the switch worked, but these containers didn't start again: %s. Start them with sudo docker start %s\n",
			strings.Join(failed, ", "), strings.Join(failed, " "))
	}
	_ = a.Exec.Run(ctx, []string{dockerBin, "compose", "version"}, out)
	return undo, nil
}

// saveContainerList writes the running containers to the job's folder and
// the log before anything stops, for starting them by hand if needed.
func (a *Applier) saveContainerList(running []string, out io.Writer) error {
	if len(running) == 0 {
		_, _ = fmt.Fprintln(out, "No containers are running.")
		return nil
	}
	dir, err := a.Exec.JobDir()
	if err != nil {
		return err
	}
	list := path.Join(dir, "running-containers.txt")
	if err := a.Exec.WriteFile(list, []byte(strings.Join(running, "\n")+"\n"), 0o600); err != nil {
		return fmt.Errorf("save the container list: %w", err)
	}
	_, _ = fmt.Fprintf(out, "Running now: %s (saved in %s).\n", strings.Join(running, ", "), list)
	return nil
}

// startContainers starts each container on its own, so one that fails
// doesn't keep the others down, and returns the ones that failed.
func (a *Applier) startContainers(ctx context.Context, names []string, out io.Writer) []string {
	var failed []string
	for _, name := range names {
		if err := a.Exec.Run(ctx, []string{dockerBin, "start", name}, out); err != nil {
			_, _ = fmt.Fprintf(out, "%s didn't start: %v\n", name, err)
			failed = append(failed, name)
		}
	}
	return failed
}

// restartDocker starts the new Docker from a clean slate. Removing the
// distribution's containerd doesn't stop its daemon, and Docker's new
// shim refuses to run under it ("shim was started through the deprecated
// API"): in the switch test every container failed to start until
// containerd was restarted. Docker then restarts after it, socket first:
// restarting docker.service alone went through the old package's socket
// and failed with "no sockets found via socket activation". Nothing runs
// in Docker at this point, so the restarts cost nothing.
func (a *Applier) restartDocker(ctx context.Context, out io.Writer) error {
	steps := [][]string{
		{systemctl, "daemon-reload"},
		{systemctl, "restart", "containerd.service"},
		{systemctl, "stop", "docker.service", "docker.socket"},
	}
	for _, argv := range steps {
		if err := a.Exec.Run(ctx, argv, out); err != nil {
			return err
		}
	}
	// Only clears a failed state from the old Docker; nothing to report.
	_ = a.Exec.Run(ctx, []string{systemctl, "reset-failed", "docker.service", "docker.socket"}, out)
	return a.Exec.Run(ctx, []string{systemctl, "enable", "--now", "docker.socket", "docker.service"}, out)
}
