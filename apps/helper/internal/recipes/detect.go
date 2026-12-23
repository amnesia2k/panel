package recipes

import (
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"go.yaml.in/yaml/v3"
)

// Detected is what the panel guesses from a repository, to fill the app
// form. Every guess comes with a note saying why, and the person can change
// any of it before anything runs.
type Detected struct {
	Runtime     string
	NodeVersion string // "default" or a line from NodeLines
	Install     string
	Build       string
	Migrate     string
	Start       string
	Port        int
	EnvExample  bool
	Notes       []string
	Warnings    []string
}

// NodeLines are the Node.js lines the app form offers.
var NodeLines = []string{"26", "24", "22", "20"}

// InspectFiles are the files Detect reads, when the repository has them.
var InspectFiles = []string{
	"package.json", ".nvmrc", ".node-version", "compose.yaml", "compose.yml", "docker-compose.yml", "docker-compose.yaml",
	"requirements.txt", "pyproject.toml", "go.mod", "Procfile",
}

// defaultAppPort is what most Node frameworks listen on.
const defaultAppPort = 3000

// nodeCodenames are the LTS names .nvmrc may use (lts/iron).
var nodeCodenames = map[string]string{"iron": "20", "jod": "22", "krypton": "24"}

var (
	firstNumber = regexp.MustCompile(`[0-9]+`)
	portFlag    = regexp.MustCompile(`(?:--port[= ]|-p )([0-9]{2,5})`)
)

// Detect fills the form from the files (path → content) and the list of
// every path in the repository.
func Detect(files map[string]string, tree []string) Detected {
	has := func(p string) bool { return slices.Contains(tree, p) }
	d := Detected{Runtime: RuntimePM2, NodeVersion: "default", Port: defaultAppPort, EnvExample: has(".env.example")}
	if d.EnvExample {
		d.Notes = append(d.Notes, "Found .env.example: the app's .env starts from it, with the values for you to fill in.")
	}
	for _, name := range []string{"compose.yaml", "compose.yml", "docker-compose.yml", "docker-compose.yaml"} {
		if content, ok := files[name]; ok {
			d.compose(name, content)
			return d
		}
	}
	switch {
	case files["package.json"] != "":
		d.node(files, has)
	case files["requirements.txt"] != "" || files["pyproject.toml"] != "":
		d.python(files)
	case files["go.mod"] != "":
		d.Build = "/usr/local/go/bin/go build -o app ."
		d.Start = "./app"
		d.Notes = append(d.Notes, "Found go.mod: a Go app, built with the Go the Go recipe installs, started as ./app. It must read the port from $PORT.")
	case has("Dockerfile"):
		d.Warnings = append(d.Warnings, "There is a Dockerfile but no compose.yaml. Add a compose.yaml (the guide shows a minimal one) to run it with Docker Compose.")
	default:
		d.Warnings = append(d.Warnings, "The panel couldn't tell what kind of app this is. Fill in the commands yourself.")
	}
	if procfile := files["Procfile"]; procfile != "" && d.Start == "" {
		for _, line := range strings.Split(procfile, "\n") {
			if cmd, ok := strings.CutPrefix(line, "web:"); ok {
				d.Start = strings.TrimSpace(cmd)
				d.Notes = append(d.Notes, "Start command from the Procfile's web line.")
			}
		}
	}
	return d
}

func (d *Detected) compose(name, content string) {
	d.Runtime = RuntimeCompose
	d.Notes = append(d.Notes, "Found "+name+": the app runs with Docker Compose (docker compose up -d --build).")
	var file struct {
		Services map[string]struct {
			Build any   `yaml:"build"`
			Ports []any `yaml:"ports"`
		} `yaml:"services"`
	}
	if yaml.Unmarshal([]byte(content), &file) != nil {
		d.Warnings = append(d.Warnings, name+" couldn't be read; check it is valid YAML.")
		return
	}
	services := make([]string, 0, len(file.Services))
	for s := range file.Services {
		services = append(services, s)
	}
	// The app is the service built from this repository; databases and
	// caches come from images. Then by name, for a stable answer.
	slices.SortFunc(services, func(x, y string) int {
		bx, by := file.Services[x].Build != nil, file.Services[y].Build != nil
		if bx != by {
			if bx {
				return -1
			}
			return 1
		}
		return strings.Compare(x, y)
	})
	portSet := false
	for _, svc := range services {
		for _, p := range file.Services[svc].Ports {
			host, port, published := composePort(p)
			if !published {
				continue
			}
			if !portSet {
				d.Port, portSet = port, true
				d.Notes = append(d.Notes, fmt.Sprintf("Port %d is the first one %s publishes (service %s).", port, name, svc))
			}
			if host != "127.0.0.1" && host != "localhost" {
				d.Warnings = append(d.Warnings, fmt.Sprintf(
					"Service %s publishes port %d on every address. Docker opens it to the internet past the firewall. "+
						"Write it as \"127.0.0.1:%d:...\" in %s so only Nginx on this server reaches it.", svc, port, port, name))
			}
		}
	}
	if !portSet {
		d.Warnings = append(d.Warnings, name+" publishes no port, so neither the panel's check nor a site can reach the app. "+
			"Publish one as \"127.0.0.1:3000:3000\".")
	}
}

// composePort reads one ports entry: "3000:3000", "127.0.0.1:8080:80",
// "8080:80/tcp", or the long form {published, host_ip}.
func composePort(p any) (host string, port int, published bool) {
	switch v := p.(type) {
	case string:
		v, _, _ = strings.Cut(v, "/")
		parts := strings.Split(v, ":")
		switch len(parts) {
		case 2:
			n, err := strconv.Atoi(parts[0])
			return "", n, err == nil
		case 3:
			n, err := strconv.Atoi(parts[1])
			return parts[0], n, err == nil
		}
	case int:
		return "", 0, false // only a container port: not published
	case map[string]any:
		n, _ := strconv.Atoi(fmt.Sprint(v["published"]))
		hostIP, _ := v["host_ip"].(string)
		return hostIP, n, n > 0
	}
	return "", 0, false
}

func (d *Detected) node(files map[string]string, has func(string) bool) {
	var pkg struct {
		Main            string            `json:"main"`
		Scripts         map[string]string `json:"scripts"`
		Engines         map[string]string `json:"engines"`
		Dependencies    map[string]string `json:"dependencies"`
		DevDependencies map[string]string `json:"devDependencies"`
		PackageManager  string            `json:"packageManager"`
	}
	if err := json.Unmarshal([]byte(files["package.json"]), &pkg); err != nil {
		d.Warnings = append(d.Warnings, "package.json couldn't be read: "+err.Error())
		return
	}
	run := "npm run"
	switch {
	case has("pnpm-lock.yaml"):
		d.Install, run = "npx --yes pnpm install --frozen-lockfile", "npx --yes pnpm run"
		d.Notes = append(d.Notes, "Found pnpm-lock.yaml: installs with pnpm (through npx).")
	case has("yarn.lock"):
		d.Install, run = "npx --yes yarn install --frozen-lockfile", "npx --yes yarn run"
		d.Notes = append(d.Notes, "Found yarn.lock: installs with Yarn (through npx).")
	case has("bun.lock") || has("bun.lockb"):
		d.Install, run = "npx --yes bun install --frozen-lockfile", "npx --yes bun run"
		d.Notes = append(d.Notes, "Found a bun lockfile: installs with Bun (through npx).")
	case has("package-lock.json"):
		d.Install = "npm ci"
		d.Notes = append(d.Notes, "Found package-lock.json: npm ci installs exactly the locked versions.")
	default:
		d.Install = "npm install"
		d.Warnings = append(d.Warnings, "There is no lockfile, so each deploy may install different versions. Commit package-lock.json.")
	}
	if _, ok := pkg.Scripts["build"]; ok {
		d.Build = run + " build"
	}
	switch {
	case pkg.Scripts["start"] != "":
		d.Start = "npm start"
		if run != "npm run" {
			d.Start = run + " start"
		}
		if m := portFlag.FindStringSubmatch(pkg.Scripts["start"]); m != nil {
			if n, err := strconv.Atoi(m[1]); err == nil && n > 0 && n < 65536 {
				d.Port = n
				d.Notes = append(d.Notes, "Port "+m[1]+" from the start script.")
			}
		}
	case has("ecosystem.config.js") || has("ecosystem.config.cjs"):
		d.Warnings = append(d.Warnings, "There is a PM2 ecosystem file, but the panel starts one process itself. Put its script in the start command.")
	case pkg.Main != "":
		d.Start = "node " + pkg.Main
	default:
		d.Warnings = append(d.Warnings, "package.json has no start script. Fill in the start command (like node dist/main.js).")
	}
	deps := func(name string) bool {
		_, a := pkg.Dependencies[name]
		_, b := pkg.DevDependencies[name]
		return a || b
	}
	if deps("next") {
		d.Notes = append(d.Notes, "A Next.js app: next start listens on $PORT, which the panel sets.")
	}
	if deps("prisma") || deps("@prisma/client") {
		d.Migrate = "npx prisma migrate deploy"
		d.Notes = append(d.Notes, "Uses Prisma: each new version runs prisma migrate deploy after the build.")
	}
	d.NodeVersion, _ = d.nodeLine(files, pkg.Engines["node"])
}

// nodeLine picks the Node.js line from .nvmrc, .node-version or engines.
func (d *Detected) nodeLine(files map[string]string, engines string) (string, bool) {
	for _, f := range []string{".nvmrc", ".node-version"} {
		v := strings.TrimSpace(files[f])
		if v == "" {
			continue
		}
		major := ""
		if name, ok := strings.CutPrefix(strings.ToLower(v), "lts/"); ok {
			major = nodeCodenames[name]
		} else {
			major = firstNumber.FindString(v)
		}
		return d.pickLine(major, f+" asks for "+v), true
	}
	if engines != "" {
		return d.pickLine(firstNumber.FindString(engines), "package.json's engines asks for node "+engines), true
	}
	return "default", false
}

func (d *Detected) pickLine(major, why string) string {
	if slices.Contains(NodeLines, major) {
		d.Notes = append(d.Notes, why+": Node.js "+major+".")
		return major
	}
	d.Warnings = append(d.Warnings, why+", which the panel doesn't offer; it uses the account's default Node.js.")
	return "default"
}

func (d *Detected) python(files map[string]string) {
	d.Install = "python3 -m venv .venv && .venv/bin/pip install -r requirements.txt"
	if files["requirements.txt"] == "" {
		d.Install = "python3 -m venv .venv && .venv/bin/pip install ."
	}
	text := strings.ToLower(files["requirements.txt"] + files["pyproject.toml"])
	switch {
	case strings.Contains(text, "gunicorn"):
		d.Start = ".venv/bin/gunicorn app:app --bind 127.0.0.1:$PORT"
	case strings.Contains(text, "uvicorn"):
		d.Start = ".venv/bin/uvicorn main:app --host 127.0.0.1 --port $PORT"
	default:
		d.Start = ".venv/bin/python app.py"
	}
	d.Notes = append(d.Notes, "A Python app: installs into a virtual environment in .venv. Check the start command names your module (app:app, main:app).")
}
