package recipes

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"
)

// What an app is doing now, and the read-only commands the app service
// runs for it: status, logs, and a look at a repository.

// AppStatus is how an app's processes are doing.
type AppStatus struct {
	Running bool `json:"running"`
	// Processes: PM2's one process, or Compose's containers.
	Processes []AppProcess `json:"processes"`
	// Exposed are Compose ports published on every address, which Docker
	// opens to the internet past the firewall.
	Exposed []string `json:"exposed,omitempty"`
}

// AppProcess is one process or container.
type AppProcess struct {
	Name     string  `json:"name"`
	Status   string  `json:"status"`
	CPU      float64 `json:"cpu,omitempty"`
	Memory   int64   `json:"memory,omitempty"`
	Restarts int     `json:"restarts,omitempty"`
	// Since is when it started, if known.
	Since *time.Time `json:"since,omitempty"`
}

// AppRunning reports whether the app's processes are all up.
func AppRunning(ctx context.Context, probe Prober, s AppSettings, home string) (bool, error) {
	st, err := ReadAppStatus(ctx, probe, s, home)
	return st.Running, err
}

// ReadAppStatus asks PM2 or Docker Compose, as the app's account.
func ReadAppStatus(ctx context.Context, probe Prober, s AppSettings, home string) (AppStatus, error) {
	if s.Runtime == RuntimeCompose {
		out, err := probe.RunAsUser(ctx, s.User, nil, composeArgs(s, "ps", "--all", "--format", "json"), nil)
		if err != nil {
			var cmdErr *CommandError
			if errors.As(err, &cmdErr) {
				// No compose file yet (never cloned), or no project.
				return AppStatus{}, nil
			}
			return AppStatus{}, err
		}
		return ParseComposePS(out), nil
	}
	// pm2 jlist would start a PM2 daemon outside the boot unit if none
	// runs; ask only when the account's PM2 is up.
	enabled, err := probe.UnitEnabled(ctx, pm2Service(s.User))
	if err != nil || !enabled {
		return AppStatus{}, err
	}
	pid, _, exists, err := probe.ReadFile(ctx, home+"/.pm2/pm2.pid")
	if err != nil || !exists {
		return AppStatus{}, err
	}
	n, err := strconv.Atoi(strings.TrimSpace(string(pid)))
	if err != nil {
		return AppStatus{}, nil
	}
	if alive, err := probe.DirExists(ctx, "/proc/"+strconv.Itoa(n)); err != nil || !alive {
		return AppStatus{}, err
	}
	out, err := probe.RunAsUser(ctx, s.User, []string{"NODE_VERSION=default"}, []string{home + "/.nvm/nvm-exec", "pm2", "jlist"}, nil)
	if err != nil {
		return AppStatus{}, err
	}
	return ParsePM2List(out, s.Name), nil
}

// composeArgs runs docker compose in the app's folder (where Compose looks
// for its file) under the app's project name. Name and folder are slugs,
// so the script has nothing to quote; the arguments go through "$@".
func composeArgs(s AppSettings, args ...string) []string {
	script := "cd " + s.Dir() + " && exec " + dockerBin + " compose --project-name " + s.Name + ` "$@"`
	return append([]string{bashBin, "-c", script, "compose"}, args...)
}

// ParsePM2List reads `pm2 jlist` for one app.
func ParsePM2List(out []byte, name string) AppStatus {
	// pm2 can print warnings before the JSON.
	if i := strings.Index(string(out), "["); i > 0 {
		out = out[i:]
	}
	var list []struct {
		Name  string `json:"name"`
		Monit struct {
			Memory int64   `json:"memory"`
			CPU    float64 `json:"cpu"`
		} `json:"monit"`
		Env struct {
			Status   string `json:"status"`
			Restarts int    `json:"restart_time"`
			Uptime   int64  `json:"pm_uptime"`
		} `json:"pm2_env"`
	}
	if json.Unmarshal(out, &list) != nil {
		return AppStatus{}
	}
	st := AppStatus{Processes: []AppProcess{}}
	for _, p := range list {
		if p.Name != name {
			continue
		}
		proc := AppProcess{Name: p.Name, Status: p.Env.Status, CPU: p.Monit.CPU, Memory: p.Monit.Memory, Restarts: p.Env.Restarts}
		if p.Env.Uptime > 0 && p.Env.Status == "online" {
			t := time.UnixMilli(p.Env.Uptime).UTC()
			proc.Since = &t
		}
		st.Processes = append(st.Processes, proc)
	}
	st.Running = len(st.Processes) > 0 && !slices.ContainsFunc(st.Processes, func(p AppProcess) bool { return p.Status != "online" })
	return st
}

// ParseComposePS reads `docker compose ps --format json`: a JSON array
// (Compose 2.0-2.20) or one object per line (2.21 and later).
func ParseComposePS(out []byte) AppStatus {
	type publisher struct {
		URL           string `json:"URL"`
		TargetPort    int    `json:"TargetPort"`
		PublishedPort int    `json:"PublishedPort"`
	}
	type container struct {
		Name       string      `json:"Name"`
		Service    string      `json:"Service"`
		State      string      `json:"State"`
		Publishers []publisher `json:"Publishers"`
	}
	var list []container
	text := strings.TrimSpace(string(out))
	if strings.HasPrefix(text, "[") {
		_ = json.Unmarshal([]byte(text), &list)
	} else {
		for _, line := range strings.Split(text, "\n") {
			var c container
			if json.Unmarshal([]byte(line), &c) == nil && c.Name != "" {
				list = append(list, c)
			}
		}
	}
	st := AppStatus{Processes: []AppProcess{}}
	for _, c := range list {
		st.Processes = append(st.Processes, AppProcess{Name: c.Service, Status: c.State})
		for _, p := range c.Publishers {
			if p.PublishedPort != 0 && (p.URL == "0.0.0.0" || p.URL == "::" || p.URL == "") {
				st.Exposed = append(st.Exposed, fmt.Sprintf("%s: port %d is open on every address", c.Service, p.PublishedPort))
			}
		}
	}
	slices.Sort(st.Exposed)
	st.Exposed = slices.Compact(st.Exposed)
	st.Running = len(st.Processes) > 0 && !slices.ContainsFunc(st.Processes, func(p AppProcess) bool { return p.Status != "running" })
	return st
}

// Commands the app service reads with.
const tailBin = "/usr/bin/tail"

// AppLogsArgv prints the app's newest log lines, run as its account: PM2's
// two log files, or Compose's logs of every service.
func AppLogsArgv(s AppSettings, home string, lines int) []string {
	n := strconv.Itoa(lines)
	if s.Runtime == RuntimeCompose {
		return composeArgs(s, "logs", "--no-color", "--timestamps", "--tail", n)
	}
	logs := home + "/.pm2/logs/" + s.Name
	return []string{tailBin, "-q", "-n", n, "--", logs + "-out.log", logs + "-error.log"}
}

// InspectArgv clones the branch's newest commit without its files (blobs
// are fetched only for what is read) into a temporary folder, prints the
// files Detect reads and the list of every path, then deletes the clone.
// Run as the app's account with GitEnv. Output: "==> FILE <name>" or
// "==> TREE" headers, each followed by content.
func InspectArgv(repo, branch string) []string {
	script := `set -e
d=$(mktemp -d)
trap 'rm -rf -- "$d"' EXIT
git clone --quiet --depth 1 --no-checkout --filter=blob:none --single-branch --branch "$1" -- "$2" "$d/r" 2>&1 >/dev/null || \
  git clone --quiet --depth 1 --no-checkout --single-branch --branch "$1" -- "$2" "$d/r"
cd "$d/r"
shift 2
for f in "$@"; do
  if git cat-file -e "HEAD:$f" 2>/dev/null; then
    printf '==> FILE %s\n' "$f"
    git show "HEAD:$f" | head -c 65536
    printf '\n'
  fi
done
printf '==> TREE\n'
git ls-tree -r --name-only HEAD | head -n 20000
`
	return append([]string{bashBin, "-c", script, "inspect", branch, repo}, InspectFiles...)
}

// ParseInspect splits InspectArgv's output.
func ParseInspect(out string) (map[string]string, []string) {
	files := map[string]string{}
	var tree []string
	current, inTree := "", false
	var b strings.Builder
	flush := func() {
		if current != "" {
			files[current] = strings.TrimSuffix(b.String(), "\n")
		}
		b.Reset()
	}
	for _, line := range strings.SplitAfter(out, "\n") {
		switch {
		case strings.HasPrefix(line, "==> FILE "):
			flush()
			current = strings.TrimSpace(strings.TrimPrefix(line, "==> FILE "))
		case line == "==> TREE\n" || line == "==> TREE":
			flush()
			current, inTree = "", true
		case inTree:
			if p := strings.TrimSpace(line); p != "" {
				tree = append(tree, p)
			}
		case current != "":
			b.WriteString(line)
		}
	}
	flush()
	return files, tree
}
