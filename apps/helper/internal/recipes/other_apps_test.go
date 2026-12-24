package recipes

import (
	"context"
	"reflect"
	"testing"
)

// otherMachine is a server with apps started outside the panel.
type otherMachine struct {
	*fakeProber
	procs      []ProcessInfo
	ports      []ListeningPort
	containers []ContainerInfo
	folders    map[string]AppFolder
	dirs       map[string][]string
}

func (m *otherMachine) Processes(context.Context) ([]ProcessInfo, error)   { return m.procs, nil }
func (m *otherMachine) Listening(context.Context) ([]ListeningPort, error) { return m.ports, nil }
func (m *otherMachine) Containers(context.Context) ([]ContainerInfo, error) {
	return m.containers, nil
}
func (m *otherMachine) AppFolderInfo(_ context.Context, dir string) (AppFolder, error) {
	return m.folders[dir], nil
}
func (m *otherMachine) ListDir(_ context.Context, dir string) ([]string, error) {
	return m.dirs[dir], nil
}
func (m *otherMachine) DirInfo(context.Context, string) (DirInfo, error) {
	return DirInfo{Exists: true, Owner: "ola"}, nil
}

func TestFindOtherApps(t *testing.T) {
	m := &otherMachine{
		fakeProber: emptyMachine(),
		procs: []ProcessInfo{
			{PID: 1, Comm: "systemd", Cwd: "/"},
			// PM2's daemon and two apps; "api" runs from dist/ and its npm
			// child holds the port.
			{PID: 10, PPID: 1, User: "ola", Cwd: "/home/ola", Unit: "pm2-ola.service", PM2Daemon: true},
			{PID: 11, PPID: 10, User: "ola", Comm: "npm", Cwd: "/var/www/api/dist", Unit: "pm2-ola.service", PM2Name: "api"},
			{PID: 12, PPID: 11, User: "ola", Comm: "node", Cwd: "/var/www/api/dist", Unit: "pm2-ola.service"},
			{PID: 13, PPID: 10, User: "ola", Comm: "node", Cwd: "/var/ola", Unit: "pm2-ola.service", PM2Name: "worker"},
			// The panel's own app, also under PM2.
			{PID: 14, PPID: 10, User: "ola", Comm: "node", Cwd: "/var/www/shop", Unit: "pm2-ola.service", PM2Name: "shop"},
			// A systemd service listening from its folder, and system daemons that listen too.
			{PID: 20, PPID: 1, User: "app", Comm: "python3", Cwd: "/srv/billing", Unit: "billing.service"},
			{PID: 30, PPID: 1, User: "postgres", Comm: "postgres", Cwd: "/var/lib/postgresql/16/main", Unit: "postgresql@16-main.service"},
			{PID: 31, PPID: 1, User: "root", Comm: "nginx", Cwd: "/", Unit: "nginx.service"},
			{PID: 32, PPID: 1, User: "root", Comm: "node", Cwd: "/opt/panel/api", Unit: "panel-api.service"},
			// Inside a container: Docker reports it.
			{PID: 40, PPID: 1, User: "root", Comm: "node", Cwd: "/app", InContainer: true},
		},
		ports: []ListeningPort{
			{Port: 3000, PIDs: []int{12}}, {Port: 8000, PIDs: []int{20}}, {Port: 5432, PIDs: []int{30}},
			{Port: 80, PIDs: []int{31}}, {Port: 8443, PIDs: []int{32}}, {Port: 3001, PIDs: []int{14}},
		},
		containers: []ContainerInfo{
			{Name: "blog-web-1", State: "running", Project: "blog", Dir: "/home/ola/blog", Ports: []int{8080}},
			{Name: "blog-db-1", State: "exited", Project: "blog", Dir: "/home/ola/blog"},
			{Name: "loose", State: "running"},
			// Deployed by release folder, like sales-tracka: the checkout is two up.
			{Name: "tracka-api-1", State: "running", Project: "tracka", Dir: "/opt/tracka/releases/64bcc3ca-1", Ports: []int{3305}},
		},
		folders: map[string]AppFolder{
			"/var/www/api":                    {Files: []string{".git", "package.json"}, Repo: "git@github.com:ola/api.git", Branch: "main"},
			"/var/www/old":                    {Files: []string{"package.json"}},
			"/var/www/html":                   {},
			"/var/www/shop":                   {Files: []string{".git"}},
			"/home/ola/blog":                  {Files: []string{"compose.yaml"}},
			"/srv/billing":                    {Files: []string{"requirements.txt"}},
			"/var/www/api/dist":               {},
			"/opt/tracka":                     {Files: []string{".git", "compose.yaml"}, Repo: "https://github.com/ola/tracka.git", Branch: "@64bcc3c"},
			"/opt/tracka/releases/64bcc3ca-1": {Files: []string{"compose.production.yaml"}},
		},
		dirs: map[string][]string{"/var/www": {"api", "html", "old", "shop"}, "/srv": {"billing"}},
	}
	managed := []AppSettings{{Name: "shop", User: "ola"}}
	got, err := FindOtherApps(context.Background(), m, managed)
	if err != nil {
		t.Fatal(err)
	}
	want := []OtherApp{
		{Dir: "/home/ola/blog", Owner: "ola", Runs: []OtherRun{{Kind: OtherCompose, Name: "blog", User: "docker", Status: "1 of 2 running"}},
			Ports: []int{8080}, AppFolder: AppFolder{Files: []string{"compose.yaml"}}},
		{Dir: "/opt/tracka", Owner: "ola", Runs: []OtherRun{{Kind: OtherCompose, Name: "tracka", User: "docker", Status: "running"}},
			Ports: []int{3305}, AppFolder: m.folders["/opt/tracka"]},
		{Dir: "/srv/billing", Owner: "ola", Runs: []OtherRun{{Kind: OtherService, Name: "billing", User: "app", Status: "running"}},
			Ports: []int{8000}, AppFolder: AppFolder{Files: []string{"requirements.txt"}}},
		{Dir: "/var/ola", Owner: "ola", Runs: []OtherRun{{Kind: OtherPM2, Name: "worker", User: "ola", Status: "online"}}},
		{Dir: "/var/www/api", Owner: "ola", Runs: []OtherRun{{Kind: OtherPM2, Name: "api", User: "ola", Status: "online"}},
			Ports: []int{3000}, AppFolder: m.folders["/var/www/api"]},
		{Dir: "/var/www/html", Owner: "ola"},
		{Dir: "/var/www/old", Owner: "ola", AppFolder: AppFolder{Files: []string{"package.json"}}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got  %+v\nwant %+v", got, want)
	}
}

func TestParseProcFiles(t *testing.T) {
	if comm, ppid, ok := ParseProcStat([]byte("123 (node (api)) S 45 123 123 0 -1")); !ok || comm != "node (api)" || ppid != 45 {
		t.Fatalf("stat: %q %d %v", comm, ppid, ok)
	}
	if _, _, ok := ParseProcStat([]byte("garbage")); ok {
		t.Fatal("stat: accepted garbage")
	}
	if uid := ParseProcUID([]byte("Name:\tnode\nUid:\t1000\t1000\t1000\t1000\n")); uid != 1000 {
		t.Fatalf("uid %d", uid)
	}
	for in, want := range map[string]struct {
		unit      string
		container bool
	}{
		"0::/system.slice/billing.service\n":                                          {"billing.service", false},
		"0::/user.slice/user-1000.slice/user@1000.service/app.slice/api.service\n":    {"api.service", false},
		"0::/user.slice/user-1000.slice/session-3.scope\n":                            {"", false},
		"0::/system.slice/docker-0123abcd.scope\n":                                    {"", true},
		"12:pids:/system.slice/x.service\n1:name=systemd:/system.slice/api.service\n": {"api.service", false},
	} {
		unit, container := ParseCgroup([]byte(in))
		if unit != want.unit || container != want.container {
			t.Errorf("%q: %q %v", in, unit, container)
		}
	}
	if !IsPM2Daemon("PM2 v5.3.1: God Daemon (/home/ola/.pm2)") || IsPM2Daemon("node /var/www/api/index.js") {
		t.Fatal("PM2 daemon")
	}
	if v := environValue([]byte("SECRET=x\x00name=api\x00pm_id=0\x00"), "name"); v != "api" {
		t.Fatalf("environ %q", v)
	}
}

func TestParseDockerPS(t *testing.T) {
	out := `{"Names":"blog-web-1","State":"running","Labels":"com.docker.compose.project=blog,com.docker.compose.project.working_dir=/home/ola/blog","Ports":"0.0.0.0:8080->80/tcp, :::8080->80/tcp"}
{"Names":"loose","State":"exited","Labels":"","Ports":""}
not json`
	got := ParseDockerPS([]byte(out))
	want := []ContainerInfo{
		{Name: "blog-web-1", State: "running", Project: "blog", Dir: "/home/ola/blog", Ports: []int{8080}},
		{Name: "loose", State: "exited"},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("%+v", got)
	}
}

func TestGitFolderFiles(t *testing.T) {
	if b := ParseGitHead([]byte("not a commit\n")); b != "" {
		t.Fatalf("junk %q", b)
	}
	if b := ParseGitHead([]byte("ref: refs/heads/feat/x\n")); b != "feat/x" {
		t.Fatalf("head %q", b)
	}
	if b := ParseGitHead([]byte("0123456789abcdef0123456789abcdef01234567\n")); b != "@0123456" {
		t.Fatalf("detached %q", b)
	}
	config := "[core]\n\turl = nope\n[remote \"upstream\"]\n\turl = https://x/y\n[remote \"origin\"]\n\turl = https://ghp_secret@github.com/ola/api.git\n"
	if r := ParseGitOrigin([]byte(config)); r != "https://ghp_secret@github.com/ola/api.git" {
		t.Fatalf("origin %q", r)
	}
	for in, want := range map[string]string{
		"https://ghp_secret@github.com/ola/api.git":   "https://github.com/ola/api.git",
		"https://ola:pass@gitlab.com/ola/api.git":     "https://gitlab.com/ola/api.git",
		"ssh://git:pass@git.example.com:2222/ola/api": "ssh://git@git.example.com:2222/ola/api",
		"git@github.com:ola/api.git":                  "git@github.com:ola/api.git",
		"":                                            "",
	} {
		if got := RedactRemote(in); got != want {
			t.Errorf("%q: %q", in, got)
		}
	}
}

func TestParseSSPIDs(t *testing.T) {
	ports := ParseSS([]byte(`LISTEN 0 511 *:3000 *:* users:(("node",pid=12,fd=20),("node",pid=13,fd=20))` + "\n"))
	if len(ports) != 1 || !reflect.DeepEqual(ports[0].PIDs, []int{12, 13}) {
		t.Fatalf("%+v", ports)
	}
}

func TestReleaseApp(t *testing.T) {
	for dir, want := range map[string]string{
		"/var/ola/sales-tracka/releases/64bcc3ca-1":     "/var/ola/sales-tracka",
		"/var/ola/sales-tracka/releases/64bcc3ca-1/api": "/var/ola/sales-tracka",
		"/srv/releases/r1":                              "/srv/releases/r1", // /srv holds apps; it isn't one
		"/var/www/api":                                  "/var/www/api",
	} {
		if got := releaseApp(dir); got != want {
			t.Errorf("releaseApp(%q) = %q, want %q", dir, got, want)
		}
	}
}
