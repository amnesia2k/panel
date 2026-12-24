package recipes

import (
	"context"
	"path"
	"slices"
	"sort"
	"strconv"
	"strings"
)

// OtherApp is an app on this server that the panel didn't deploy: started
// with PM2, Docker Compose or systemd by hand, or another tool. The Apps
// page shows them read-only, so the person sees everything that runs.
type OtherApp struct {
	// Dir is the app's folder: where it runs, or its Git checkout above.
	Dir   string
	Owner string // the folder's owner, "" when unknown
	// Runs is how it runs now; empty for a folder with nothing running.
	Runs  []OtherRun
	Ports []int
	AppFolder
}

// OtherRun is one way an app runs.
type OtherRun struct {
	Kind   string // OtherPM2, OtherCompose, OtherService, OtherProcess
	Name   string // PM2's app name, the Compose project, the unit, or the program
	User   string // the account it runs as
	Status string // "online", "running", "2 of 3 running", "exited", ...
}

// Kinds of OtherRun.
const (
	OtherPM2     = "pm2"
	OtherCompose = "compose"
	OtherService = "service"
	OtherProcess = "process"
)

// appFolderRoots are listed folder by folder even when nothing runs in
// them: where the panel, and most guides, put apps.
var appFolderRoots = []string{"/var/www", "/srv"}

// systemDirs hold programs and their data, never an app's folder: a
// process running there (postgres in /var/lib/postgresql, the panel in
// /opt/panel) is part of the system.
var systemDirs = []string{"/usr", "/etc", "/proc", "/sys", "/run", "/boot", "/snap", "/var/lib", "/var/spool",
	"/var/cache", "/var/log", "/var/run", "/opt/panel"}

// topDirs are folders that hold apps but are never one themselves.
var topDirs = []string{"/", "/var", "/home", "/srv", "/opt", "/var/www", "/root", "/tmp"}

// maxAppDirClimb is how far above where a process runs its Git checkout
// is looked for: an app run from dist/ or apps/api/src.
const maxAppDirClimb = 4

// FindOtherApps lists what runs, or is kept, outside the panel's apps:
// PM2's apps, Compose projects, other programs listening on a port from an
// app's folder, and every folder in /var/www and /srv.
func FindOtherApps(ctx context.Context, probe Prober, managed []AppSettings) ([]OtherApp, error) {
	procs, err := probe.Processes(ctx)
	if err != nil {
		return nil, err
	}
	// Without ports or Docker the list is shorter, not wrong.
	ports, _ := probe.Listening(ctx)
	containers, _ := probe.Containers(ctx)

	f := &otherFinder{ctx: ctx, probe: probe, groups: map[string]*OtherApp{}, folders: map[string]AppFolder{}}
	f.addProcesses(procs, ports)
	f.addContainers(containers)
	f.addFolders()
	return f.result(managed), nil
}

type otherFinder struct {
	ctx     context.Context
	probe   Prober
	groups  map[string]*OtherApp
	folders map[string]AppFolder
}

func (f *otherFinder) folder(dir string) AppFolder {
	if info, ok := f.folders[dir]; ok {
		return info
	}
	info, _ := f.probe.AppFolderInfo(f.ctx, dir)
	f.folders[dir] = info
	return info
}

func (f *otherFinder) group(dir string) *OtherApp {
	g, ok := f.groups[dir]
	if !ok {
		g = &OtherApp{Dir: dir}
		f.groups[dir] = g
	}
	return g
}

func (g *OtherApp) add(run OtherRun, ports []int) {
	if !slices.Contains(g.Runs, run) {
		g.Runs = append(g.Runs, run)
	}
	for _, p := range ports {
		if !slices.Contains(g.Ports, p) {
			g.Ports = append(g.Ports, p)
		}
	}
}

// addProcesses finds PM2's apps (every child of a PM2 daemon) and other
// programs that listen on a port from an app's folder.
func (f *otherFinder) addProcesses(procs []ProcessInfo, ports []ListeningPort) {
	byPID := map[int]ProcessInfo{}
	daemons := map[int]bool{}
	for _, p := range procs {
		byPID[p.PID] = p
		if p.PM2Daemon && !p.InContainer {
			daemons[p.PID] = true
		}
	}
	portsOf := map[int][]int{} // app's top process → its ports
	for _, lp := range ports {
		for _, pid := range lp.PIDs {
			if top, ok := appTop(byPID, daemons, pid); ok && !slices.Contains(portsOf[top], lp.Port) {
				portsOf[top] = append(portsOf[top], lp.Port)
			}
		}
	}
	for _, p := range procs {
		if p.InContainer || p.Cwd == "" {
			continue
		}
		if daemons[p.PPID] {
			name := p.PM2Name
			if name == "" {
				name = p.Comm
			}
			f.group(f.appDir(p.Cwd)).add(OtherRun{Kind: OtherPM2, Name: name, User: p.User, Status: "online"}, portsOf[p.PID])
			continue
		}
		listens, ok := portsOf[p.PID]
		if !ok || !appLike(p) {
			continue
		}
		run := OtherRun{Kind: OtherProcess, Name: p.Comm, User: p.User, Status: "running"}
		if p.Unit != "" {
			run.Kind, run.Name = OtherService, strings.TrimSuffix(p.Unit, ".service")
		}
		f.group(f.appDir(p.Cwd)).add(run, listens)
	}
}

// appTop is the process an app is known by: PM2's child for a PM2 app
// (whose own children may hold the port, as with npm start), or the
// topmost process of the same service. False inside a container.
func appTop(byPID map[int]ProcessInfo, daemons map[int]bool, pid int) (int, bool) {
	cur, ok := byPID[pid]
	if !ok || cur.InContainer {
		return 0, false
	}
	for range 64 { // a bound, in case the table changed while it was read
		if daemons[cur.PPID] {
			return cur.PID, true
		}
		parent, ok := byPID[cur.PPID]
		if !ok || parent.PID == 1 || cur.Unit == "" || parent.Unit != cur.Unit {
			break
		}
		cur = parent
	}
	return cur.PID, true
}

// appLike is a process that runs from an app's folder, not the system's.
func appLike(p ProcessInfo) bool {
	if slices.Contains(topDirs, p.Cwd) || strings.HasPrefix(p.Unit, "panel") {
		return false
	}
	for _, d := range systemDirs {
		if p.Cwd == d || strings.HasPrefix(p.Cwd, d+"/") {
			return false
		}
	}
	return true
}

// appDir is the app's folder for something running in cwd: the nearest
// Git checkout at or above it; failing that, the app a release folder
// belongs to (<app>/releases/<id>, as release-based deploys lay it out);
// or cwd itself.
func (f *otherFinder) appDir(cwd string) string {
	dir := path.Clean(cwd)
	for range maxAppDirClimb + 1 {
		if slices.Contains(topDirs, dir) || path.Dir(dir) == "/home" {
			break
		}
		if slices.Contains(f.folder(dir).Files, ".git") {
			return dir
		}
		dir = path.Dir(dir)
	}
	return releaseApp(path.Clean(cwd))
}

// releaseApp is <app> for a folder inside <app>/releases/<id>, else dir.
func releaseApp(dir string) string {
	for d := dir; d != "/" && d != "."; d = path.Dir(d) {
		if path.Base(path.Dir(d)) == "releases" {
			if app := path.Dir(path.Dir(d)); !slices.Contains(topDirs, app) {
				return app
			}
		}
	}
	return dir
}

// addContainers adds each Compose project, in the folder it was started
// from. A container outside Compose has no folder, so it isn't listed.
func (f *otherFinder) addContainers(containers []ContainerInfo) {
	type project struct {
		dir            string
		ports          []int
		running, total int
		state          string
	}
	projects := map[string]*project{}
	var order []string
	for _, c := range containers {
		if c.Project == "" || c.Dir == "" {
			continue
		}
		p, ok := projects[c.Project]
		if !ok {
			p = &project{dir: path.Clean(c.Dir), state: c.State}
			projects[c.Project] = p
			order = append(order, c.Project)
		}
		p.total++
		if c.State == "running" {
			p.running++
		}
		p.ports = append(p.ports, c.Ports...)
	}
	for _, name := range order {
		p := projects[name]
		status := p.state
		switch {
		case p.running == p.total:
			status = "running"
		case p.running > 0:
			status = strconv.Itoa(p.running) + " of " + strconv.Itoa(p.total) + " running"
		}
		// Like a process, a project started from a release folder
		// (<app>/releases/<id>) belongs to the checkout above it.
		f.group(f.appDir(p.dir)).add(OtherRun{Kind: OtherCompose, Name: name, User: "docker", Status: status}, p.ports)
	}
}

// addFolders adds every folder in /var/www and /srv, running or not and
// Git checkout or not: people keep apps there, and they want to see each
// one and who owns it.
func (f *otherFinder) addFolders() {
	for _, root := range appFolderRoots {
		names, err := f.probe.ListDir(f.ctx, root)
		if err != nil {
			continue
		}
		for _, name := range names {
			dir := root + "/" + name
			if ok, err := f.probe.DirExists(f.ctx, dir); err == nil && ok {
				f.group(dir)
			}
		}
	}
}

// result drops the panel's own apps and fills in each folder's details.
func (f *otherFinder) result(managed []AppSettings) []OtherApp {
	out := []OtherApp{}
	for dir, g := range f.groups {
		if isManagedDir(dir, managed) || slices.ContainsFunc(g.Runs, func(r OtherRun) bool { return isManagedRun(r, managed) }) {
			continue
		}
		g.AppFolder = f.folder(dir)
		if info, err := f.probe.DirInfo(f.ctx, dir); err == nil {
			g.Owner = info.Owner
		}
		sort.Ints(g.Ports)
		out = append(out, *g)
	}
	sort.Slice(out, func(a, b int) bool { return out[a].Dir < out[b].Dir })
	return out
}

func isManagedDir(dir string, managed []AppSettings) bool {
	for _, s := range managed {
		if dir == s.Dir() || strings.HasPrefix(dir, s.Dir()+"/") {
			return true
		}
	}
	return false
}

// isManagedRun is the panel's own app seen from PM2 or Compose (which
// both run it under the app's name).
func isManagedRun(r OtherRun, managed []AppSettings) bool {
	for _, s := range managed {
		if (r.Kind == OtherPM2 && r.Name == s.Name && r.User == s.User) || (r.Kind == OtherCompose && r.Name == s.Name) {
			return true
		}
	}
	return false
}

// ManagedApps reads the settings of every app the panel deployed. A
// damaged record is skipped: its folder then shows as another app, which
// is true.
func ManagedApps(ctx context.Context, probe Prober) ([]AppSettings, error) {
	names, err := probe.ListDir(ctx, strings.TrimSuffix(AppsRecord, "/"))
	if err != nil {
		return nil, err
	}
	var out []AppSettings
	for _, file := range names {
		name, ok := strings.CutSuffix(file, ".json")
		if !ok || !slugPattern.MatchString(name) {
			continue
		}
		data, _, exists, err := probe.ReadFile(ctx, AppRecordPath(name))
		if err != nil || !exists {
			continue
		}
		if rec, err := ParseAppRecord(data); err == nil {
			out = append(out, rec.Settings)
		}
	}
	return out, nil
}

// BrowsableDir reports whether the panel lets someone browse dir: a folder
// in /var/www or /srv, or one the Apps page lists (an app running
// elsewhere, like /var/ola). Anything else, /etc or a home folder, is
// refused, however it is spelled.
func BrowsableDir(ctx context.Context, probe Prober, dir string) (bool, error) {
	if dir != path.Clean(dir) || !path.IsAbs(dir) {
		return false, nil
	}
	if ok, err := probe.DirExists(ctx, dir); err != nil || !ok {
		return false, err
	}
	if slices.Contains(appFolderRoots, path.Dir(dir)) {
		return true, nil
	}
	managed, err := ManagedApps(ctx, probe)
	if err != nil {
		return false, err
	}
	others, err := FindOtherApps(ctx, probe, managed)
	if err != nil {
		return false, err
	}
	return slices.ContainsFunc(others, func(a OtherApp) bool { return a.Dir == dir }), nil
}
