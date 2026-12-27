package recipes

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"regexp"
	"slices"
	"strings"
	"testing"

	"panel/helper/internal/execx"
)

// testKey builds a well-formed public key line of the given type.
func testKey(kind, comment string) string {
	blob := binary.BigEndian.AppendUint32(nil, uint32(len(kind)))
	blob = append(blob, kind...)
	blob = binary.BigEndian.AppendUint32(blob, 32)
	blob = append(blob, make([]byte, 32)...)
	line := kind + " " + base64.StdEncoding.EncodeToString(blob)
	if comment != "" {
		line += " " + comment
	}
	return line
}

func TestParseSSHKey(t *testing.T) {
	good := testKey("ssh-ed25519", "me@laptop")
	if got, err := ParseSSHKey("  " + strings.Replace(good, " ", "   ", 1) + "\t"); err != nil || got != good {
		t.Fatalf("good key: %q %v", got, err)
	}
	ed := testKey("ssh-ed25519", "")
	for name, line := range map[string]string{
		"private":         "-----BEGIN OPENSSH PRIVATE KEY-----",
		"two lines":       good + "\n" + good,
		"options":         `command="sh" ` + good,
		"unknown type":    "ssh-dss AAAAB3NzaC1kc3M=",
		"bad base64":      "ssh-ed25519 !!!",
		"type mismatch":   "ssh-rsa " + strings.Fields(ed)[1],
		"comment escapes": ed + " $(reboot)",
		"just a type":     "ssh-ed25519",
	} {
		if _, err := ParseSSHKey(line); err == nil {
			t.Errorf("%s: accepted %q", name, line)
		}
	}
	if sshKeyID(`no-pty `+good) != sshKeyID(ed) {
		t.Fatal("the same key with options and another comment must have the same id")
	}
}

func TestSystemParsers(t *testing.T) {
	logins := ParseKeyLogins([]byte("Accepted password for bob from 1.2.3.4 port 1 ssh2\n" +
		"Accepted publickey for alice from 1.2.3.4 port 2 ssh2: ED25519 SHA256:x\n" +
		"Accepted publickey for alice from 5.6.7.8 port 3 ssh2: ED25519 SHA256:x\n"))
	if !slices.Equal(logins, []string{"alice"}) {
		t.Errorf("key logins: %v", logins)
	}
	if ports := ParseSSHDPorts([]byte("port 22\nport 2222\nport 22\npermitrootlogin no\n")); !slices.Equal(ports, []int{22, 2222}) {
		t.Errorf("ports: %v", ports)
	}
	rules := ParseUFWAdded([]byte("Added user rules (see 'ufw status' for running firewall):\nufw allow 22/tcp\nufw limit 2222/tcp\n"))
	if !slices.Equal(rules, []string{"allow 22/tcp", "limit 2222/tcp"}) {
		t.Errorf("ufw: %v", rules)
	}
	swaps := ParseProcSwaps([]byte("Filename\tType\tSize\tUsed\tPriority\n/swapfile file 2097148 0 -2\n/dev/vda2 partition 1048572 0 -3\n"))
	if swaps.TotalBytes != (2097148+1048572)<<10 || swaps.Files["/swapfile"] != 2097148<<10 {
		t.Errorf("swaps: %+v", swaps)
	}
	osr := ParseOSRelease([]byte("PRETTY_NAME=\"Debian GNU/Linux 12 (bookworm)\"\nID=debian\nVERSION_CODENAME=bookworm\n"))
	if osr.ID != "debian" || osr.Codename != "bookworm" || !strings.HasPrefix(osr.Pretty, "Debian") {
		t.Errorf("os-release: %+v", osr)
	}
	sim := parseAptSim([]byte("Remv nginx [1.22]\nRemv nginx-common [1.22]\nInst openssl [3.0.1] (3.0.2 Debian:12)\n"), "Remv")
	if !slices.Equal(sim, []string{"nginx", "nginx-common"}) {
		t.Errorf("apt sim: %v", sim)
	}
}

func TestHostsWithName(t *testing.T) {
	debian := "127.0.0.1\tlocalhost\n127.0.1.1\tvps-123.provider.net vps-123\n::1\tlocalhost\n"
	got := HostsWithName(debian, "vps-123.provider.net", "web-1.example.com")
	if !strings.Contains(got, "127.0.1.1\tweb-1.example.com web-1\n") || strings.Contains(got, "vps-123") {
		t.Errorf("replace: %q", got)
	}
	if HostsWithName(got, "web-1.example.com", "web-1.example.com") != got {
		t.Error("already right must be unchanged")
	}
	added := HostsWithName("127.0.0.1 localhost\n::1 localhost\n", "vps", "web-1")
	if !strings.Contains(added, "127.0.0.1 localhost\n127.0.1.1\tweb-1\n::1") {
		t.Errorf("add: %q", added)
	}
	if !FstabHasSwap("UUID=x / ext4 defaults 0 1\n/swapfile none swap sw 0 0\n", "/swapfile") ||
		FstabHasSwap("#/swapfile none swap sw 0 0\n", "/swapfile") {
		t.Error("fstab swap detection")
	}
}

// stepMachine is a fake server for the planners of the newer step kinds.
type stepMachine struct {
	*fakeProber
	users    map[string]UserInfo
	admins   []string
	keyUsers []string
	keyErr   error
	fw       FirewallState
	swap     SwapState
	removes  []string
	running  int
	sources  []string
	gone     map[string]bool
}

func newStepMachine() *stepMachine {
	return &stepMachine{
		fakeProber: emptyMachine(),
		users:      map[string]UserInfo{"root": {Exists: true, Home: "/root", System: true}},
		swap:       SwapState{Files: map[string]int64{}, FreeBytes: 20 << 30, MemBytes: 1 << 30},
	}
}

func (m *stepMachine) User(_ context.Context, n string) (UserInfo, error) { return m.users[n], nil }
func (m *stepMachine) AdminUsers(context.Context) ([]string, error)       { return m.admins, nil }
func (m *stepMachine) SSHKeyLogins(context.Context, []string) ([]string, error) {
	return m.keyUsers, m.keyErr
}
func (m *stepMachine) Firewall(context.Context) (FirewallState, error) { return m.fw, nil }
func (m *stepMachine) Swap(context.Context) (SwapState, error)         { return m.swap, nil }
func (m *stepMachine) AptSourcesMentioning(context.Context, string) ([]string, error) {
	return m.sources, nil
}
func (m *stepMachine) UnitExists(_ context.Context, unit string) (bool, error) {
	return !m.gone[unit], nil
}
func (m *stepMachine) RunningContainers(context.Context) (int, error) { return m.running, nil }
func (m *stepMachine) SimulateRemove(context.Context, []string) ([]string, error) {
	return m.removes, nil
}

func plan(t *testing.T, id string, inputs map[string]any, m Prober) (*Plan, error) {
	t.Helper()
	c, err := LoadCatalog()
	if err != nil {
		t.Fatal(err)
	}
	r, ok := c.Get(id)
	if !ok {
		t.Fatalf("no recipe %s", id)
	}
	return MakePlan(context.Background(), r, inputs, m)
}

func rules(p *Plan) []string {
	var out []string
	for _, c := range p.Changes {
		if c.Rule != "" {
			out = append(out, c.Rule)
		}
	}
	return out
}

func TestFirewallPlanLetsSSHAndPanelInFirst(t *testing.T) {
	m := newStepMachine()
	p, err := plan(t, "firewall", nil, m)
	if err != nil {
		t.Fatal(err)
	}
	// The limit rule covers ssh, so there is no separate allow for 22.
	want := []string{"limit 22/tcp", "allow 8443/tcp", "allow 80/tcp", "allow 443/tcp"}
	if got := rules(p); !slices.Equal(got, want) {
		t.Fatalf("rules %v, want %v", got, want)
	}
	if last := p.Changes[len(p.Changes)-1]; last.Kind != StepFirewallEnable {
		t.Fatalf("enable must come last, got %s", last.Kind)
	}

	m.packages["ufw"] = true
	m.fw = FirewallState{Installed: true, Active: true, Rules: []string{"limit 22/tcp", "allow 8443/tcp", "allow 80", "allow 443/tcp"}}
	if p, _ := plan(t, "firewall", nil, m); p.State() != StateDone {
		t.Fatalf("all rules present: %s %+v", p.State(), p.Changes)
	}
}

func TestSSHHardeningGuards(t *testing.T) {
	m := newStepMachine()
	_, err := plan(t, "ssh-hardening", nil, m)
	var blocked *BlockedError
	if !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "no admin user") {
		t.Fatalf("no admin: %v", err)
	}
	m.admins = []string{"alice"}
	p, err := plan(t, "ssh-hardening", nil, m)
	if err != nil || len(p.Changes) != 2 || p.Changes[1].Kind != StepServiceReload {
		t.Fatalf("root only: %+v %v", p, err)
	}
	if _, err := plan(t, "ssh-hardening", map[string]any{"disable_passwords": true}, m); !errors.As(err, &blocked) {
		t.Fatalf("no key login yet: %v", err)
	}
	m.keyUsers = []string{"bob", "alice"}
	if _, err := plan(t, "ssh-hardening", map[string]any{"disable_passwords": true}, m); err != nil {
		t.Fatalf("alice logged in with a key: %v", err)
	}
	// A log too slow to search is a refusal the person can act on, not
	// "the helper failed".
	m.keyErr = fmt.Errorf("journalctl: execx: /usr/bin/journalctl %w after 20s", execx.ErrTimedOut)
	if _, err := plan(t, "ssh-hardening", map[string]any{"disable_passwords": true}, m); !errors.As(err, &blocked) ||
		!strings.Contains(blocked.Reason, "took too long") {
		t.Fatalf("slow log: %v", err)
	}
}

func TestAdminUserPlan(t *testing.T) {
	m := newStepMachine()
	key := testKey("ssh-ed25519", "me@laptop")
	in := map[string]any{"username": "alice", "password": "correct horse battery", "ssh_key": key}
	p, err := plan(t, "admin-user", in, m)
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Changes) != 2 || p.Changes[0].Kind != StepUserCreate || p.Changes[0].Secret != "correct horse battery" {
		t.Fatalf("changes: %+v", p.Changes)
	}
	if k := p.Changes[1]; k.Path != "/home/alice/.ssh/authorized_keys" || k.Content != key+"\n" || k.Mode != "0600" {
		t.Fatalf("key change: %+v", k)
	}
	// The password never reaches the fingerprint the browser sees.
	other := map[string]any{"username": "alice", "password": "another long password", "ssh_key": key}
	p2, _ := plan(t, "admin-user", other, m)
	if p.Hash() != p2.Hash() {
		t.Fatal("the plan hash depends on the password")
	}

	if _, err := plan(t, "admin-user", map[string]any{"username": "alice"}, m); !isFieldError(err, "password") {
		t.Fatalf("new user without password: %v", err)
	}
	if _, err := plan(t, "admin-user", map[string]any{"username": "alice", "password": "ninechars"}, m); !isFieldError(err, "password") {
		t.Fatalf("9-character password: %v", err)
	}
	if _, err := plan(t, "admin-user", map[string]any{"username": "alice", "password": "tencharsok"}, m); err != nil {
		t.Fatalf("10-character password: %v", err)
	}
	if _, err := plan(t, "admin-user", map[string]any{"username": "root"}, m); !isFieldError(err, "username") {
		t.Fatalf("root: %v", err)
	}
	m.users["alice"] = UserInfo{Exists: true, Home: "/home/alice", Groups: []string{"alice", "sudo"}}
	m.files["/home/alice/.ssh/authorized_keys"] = "no-pty " + strings.TrimSuffix(key, " me@laptop") + " old-comment\n"
	if p, err := plan(t, "admin-user", map[string]any{"username": "alice", "ssh_key": key}, m); err != nil || p.State() != StateDone {
		t.Fatalf("existing admin with the key: %+v %v", p, err)
	}
}

func isFieldError(err error, field string) bool {
	var ie InputErrors
	return errors.As(err, &ie) && slices.ContainsFunc(ie, func(f FieldError) bool { return f.Field == field })
}

func TestSwapPlan(t *testing.T) {
	m := newStepMachine()
	p, err := plan(t, "swap", nil, m)
	if err != nil || len(p.Changes) != 2 || p.Changes[0].SizeMiB != 2048 || p.Changes[1].Path != "/etc/fstab" {
		t.Fatalf("fresh: %+v %v", p, err)
	}
	m.swap.TotalBytes = 1900 << 20
	if p, _ := plan(t, "swap", nil, m); p.State() != StateDone {
		t.Fatal("1900 MiB of swap is close enough to 2048")
	}
	m.swap = SwapState{Files: map[string]int64{}, FreeBytes: 2 << 30, MemBytes: 1 << 30}
	var blocked *BlockedError
	if _, err := plan(t, "swap", nil, m); !errors.As(err, &blocked) {
		t.Fatalf("a nearly full disk must block: %v", err)
	}
}

func TestDockerPlanBlocksOnConflicts(t *testing.T) {
	m := newStepMachine()
	m.packages["docker.io"] = true
	var blocked *BlockedError
	if _, err := plan(t, "docker", nil, m); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "docker.io") || !strings.Contains(blocked.Reason, "keep it") {
		t.Fatalf("docker.io installed: %v", err)
	}
}

func TestDockerPlanWontRestartRunningContainers(t *testing.T) {
	m := newStepMachine()
	m.running = 3
	// A fresh install: nothing runs yet, so the restart is safe.
	fresh := newStepMachine()
	if _, err := plan(t, "docker", nil, fresh); err != nil {
		t.Fatalf("fresh: %v", err)
	}
	// Docker already installed from Docker's repo, containers running, no
	// daemon.json: writing it would need a restart.
	for _, p := range []string{"docker-ce", "docker-ce-cli", "containerd.io", "docker-buildx-plugin", "docker-compose-plugin"} {
		m.packages[p] = true
	}
	m.sources = []string{"/etc/apt/sources.list.d/docker.list"}
	// Installed but not started at boot: enabling it needs no restart, so
	// it must not trip the guard on its own.
	m.enabled["docker.service"] = false
	var blocked *BlockedError
	if _, err := plan(t, "docker", nil, m); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "3 container") {
		t.Fatalf("running containers: %v", err)
	}
	if _, err := plan(t, "docker", map[string]any{"log_limits": false}, m); err != nil {
		t.Fatalf("without log limits nothing restarts: %v", err)
	}
}

func TestSecretsCantBeWrittenIntoFiles(t *testing.T) {
	_, err := Parse([]byte(`id: leak
title: Leak
group: x
inputs:
  - name: pw
    type: password
steps:
  - kind: file.write
    path: /etc/sysctl.d/99-leak.conf
    content: "{{ pw }}"
`))
	if err == nil {
		t.Fatal("a password in file content was accepted")
	}
}

// recorder is an Executor that records commands instead of running them.
type recorder struct {
	argv   [][]string
	stdin  []string
	files  map[string]string
	status int
	// refused is how many HTTP checks find nothing listening first.
	refused int
}

func (r *recorder) Run(_ context.Context, argv []string, _ io.Writer) error {
	r.argv = append(r.argv, argv)
	return nil
}
func (r *recorder) RunInput(_ context.Context, argv []string, stdin []byte, _ io.Writer) error {
	r.argv = append(r.argv, argv)
	r.stdin = append(r.stdin, string(stdin))
	return nil
}
func (r *recorder) WriteFile(p string, c []byte, _ fs.FileMode) error {
	if r.files == nil {
		r.files = map[string]string{}
	}
	r.files[p] = string(c)
	return nil
}
func (r *recorder) RemoveFile(string) error                            { return nil }
func (r *recorder) Backup(string, []byte, fs.FileMode) (string, error) { return "/backup", nil }
func (r *recorder) MakeDir(string, fs.FileMode, string) error          { return nil }
func (r *recorder) Chown(string, string) error                         { return nil }
func (r *recorder) RunAs(_ context.Context, user string, argv []string, stdin []byte, _ io.Writer) error {
	r.argv = append(r.argv, append([]string{"as:" + user}, argv...))
	if stdin != nil {
		r.stdin = append(r.stdin, string(stdin))
	}
	return nil
}
func (r *recorder) Download(_ context.Context, url, _ string, _ int64, _ io.Writer) (string, error) {
	r.argv = append(r.argv, []string{"download", url})
	return "/job/archive.tar.gz", nil
}
func (r *recorder) JobDir() (string, error) { return "/job", nil }
func (r *recorder) Symlink(target, p string) error {
	r.argv = append(r.argv, []string{"symlink", target, p})
	return nil
}
func (r *recorder) Chmod(p string, m fs.FileMode) error {
	r.argv = append(r.argv, []string{"chmod", p, m.String()})
	return nil
}
func (r *recorder) HTTPStatus(_ context.Context, url, connectTo string, _ bool) (int, error) {
	r.argv = append(r.argv, []string{"get", url, connectTo})
	if r.refused > 0 {
		r.refused--
		return 0, errors.New("connect: connection refused")
	}
	return r.status, nil
}

func TestApplyUserCreateSendsPasswordOnStdin(t *testing.T) {
	rec := &recorder{}
	a := &Applier{Exec: rec, Probe: newStepMachine()}
	undo, err := a.Apply(context.Background(), Change{Kind: StepUserCreate, User: "alice", Groups: []string{"sudo"}, Secret: "s3cret-pass-word"}, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if undo.Kind != undoUserDelete || undo.User != "alice" {
		t.Fatalf("undo: %+v", undo)
	}
	for _, argv := range rec.argv {
		if slices.ContainsFunc(argv, func(s string) bool { return strings.Contains(s, "s3cret") }) {
			t.Fatalf("password on a command line: %v", argv)
		}
	}
	if len(rec.stdin) != 1 || rec.stdin[0] != "alice:s3cret-pass-word\n" {
		t.Fatalf("stdin: %q", rec.stdin)
	}
}

func TestFirewallEnableRefusesALockout(t *testing.T) {
	m := newStepMachine()
	m.fw = FirewallState{Installed: true, Rules: []string{"allow 22/tcp"}}
	a := &Applier{Exec: &recorder{}, Probe: m}
	if _, err := a.Apply(context.Background(), Change{Kind: StepFirewallEnable}, io.Discard); err == nil || !strings.Contains(err.Error(), "8443/tcp") {
		t.Fatalf("panel port not allowed: %v", err)
	}
	m.fw.Rules = append(m.fw.Rules, "allow 8443/tcp")
	if _, err := a.Apply(context.Background(), Change{Kind: StepFirewallEnable}, io.Discard); err != nil {
		t.Fatal(err)
	}
}

func TestRevertRefusesToRemoveOthersPackages(t *testing.T) {
	m := newStepMachine()
	m.packages["fail2ban"] = true
	m.removes = []string{"fail2ban", "someones-app"}
	rec := &recorder{}
	a := &Applier{Exec: rec, Probe: m}
	err := a.Revert(context.Background(), Undo{Kind: undoAptRemove, Packages: []string{"fail2ban"}}, io.Discard)
	if err == nil || !strings.Contains(err.Error(), "someones-app") || len(rec.argv) != 0 {
		t.Fatalf("err %v, ran %v", err, rec.argv)
	}
	m.removes = []string{"fail2ban"}
	if err := a.Revert(context.Background(), Undo{Kind: undoAptRemove, Packages: []string{"fail2ban"}}, io.Discard); err != nil || len(rec.argv) != 1 {
		t.Fatalf("err %v, ran %v", err, rec.argv)
	}
}

func TestUndoSkipsTheRestartOfARemovedService(t *testing.T) {
	m := newStepMachine()
	m.gone = map[string]bool{"fail2ban.service": true}
	rec := &recorder{}
	a := &Applier{Exec: rec, Probe: m}
	if err := a.Revert(context.Background(), Undo{Kind: undoServiceRestart, Unit: "fail2ban.service"}, io.Discard); err != nil || len(rec.argv) != 0 {
		t.Fatalf("err %v, ran %v", err, rec.argv)
	}
}

func TestSSHReloadChecksTheConfigFirst(t *testing.T) {
	rec := &recorder{}
	a := &Applier{Exec: rec, Probe: newStepMachine()}
	if _, err := a.Apply(context.Background(), Change{Kind: StepServiceReload, Unit: sshUnit}, io.Discard); err != nil {
		t.Fatal(err)
	}
	if len(rec.argv) != 2 || rec.argv[0][0] != sshdBin || rec.argv[0][1] != "-t" {
		t.Fatalf("ran %v", rec.argv)
	}
}

func TestDockerAccessWaitsForTheDockerGroup(t *testing.T) {
	m := newStepMachine()
	m.users["alice"] = UserInfo{Exists: true, Home: "/home/alice", Groups: []string{"alice", "sudo"}}
	m.files["/etc/group"] = "root:x:0:\nsudo:x:27:alice\nalice:x:1000:\n"
	var blocked *BlockedError
	if _, err := plan(t, "docker-access", map[string]any{"username": "alice"}, m); !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "Set up Docker first") {
		t.Fatalf("want the docker group guard, got %v", err)
	}
	m.files["/etc/group"] += "docker:x:999:\n"
	if _, err := plan(t, "docker-access", map[string]any{"username": "alice"}, m); err != nil {
		t.Fatal(err)
	}
}

func TestGroupUndoSkipsGroupsTheUserIsNotIn(t *testing.T) {
	m := newStepMachine()
	m.users["alice"] = UserInfo{Exists: true, Home: "/home/alice", Groups: []string{"alice", "docker"}}
	rec := &recorder{}
	a := &Applier{Exec: rec, Probe: m}
	undo := Undo{Kind: undoGroupsRemove, User: "alice", Groups: []string{"docker", "sudo"}}
	if err := a.Revert(context.Background(), undo, io.Discard); err != nil || len(rec.argv) != 1 || !slices.Contains(rec.argv[0], "docker") {
		t.Fatalf("err %v, ran %v", err, rec.argv)
	}
}

func TestGrepFoundNothing(t *testing.T) {
	if !grepFoundNothing(execx.Result{ExitCode: 1}) {
		t.Error("exit 1 with no stderr is journalctl's \"no match\"")
	}
	if grepFoundNothing(execx.Result{ExitCode: 1, Stderr: []byte("journalctl: unrecognized option '--grep'\n")}) {
		t.Error("a refused option must fall back to reading every line")
	}
	if grepFoundNothing(execx.Result{ExitCode: 0}) {
		t.Error("exit 0 is a match, not nothing")
	}
}

func TestKeyLoginPattern(t *testing.T) {
	got := keyLoginPattern([]string{"ola", "a.b"})
	if got != `^Accepted publickey for (?:ola|a\.b) ` {
		t.Fatalf("pattern: %s", got)
	}
	re := regexp.MustCompile(got)
	if !re.MatchString("Accepted publickey for ola from 1.2.3.4 port 2 ssh2") ||
		re.MatchString("Accepted publickey for olabot from 1.2.3.4 port 2 ssh2") ||
		re.MatchString("Accepted publickey for root from 1.2.3.4 port 2 ssh2") {
		t.Fatal("the pattern must match only the given users' key logins")
	}
}
