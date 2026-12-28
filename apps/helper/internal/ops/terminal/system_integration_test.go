//go:build systemintegration && linux

// Opens real terminals with systemd-run, PAM and a pty on the machine it
// runs on. Only for a throwaway systemd container or VM with Panel
// installed (it needs /etc/pam.d/panel-terminal), as root:
//
//	GOOS=linux go test -c -tags systemintegration -o terminal.test ./internal/ops/terminal
//	(copy into the box) ./terminal.test -test.v
//
// installer/test/run-terminal-test.sh covers the same through the API on
// all four distributions.
package terminal

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// The unit runs this test binary as `shell-exec`, standing in for the
// helper binary.
func TestMain(m *testing.M) {
	if len(os.Args) > 1 && os.Args[1] == "shell-exec" {
		os.Exit(ShellExec(os.Args[2:]))
	}
	os.Exit(m.Run())
}

const testAccount = "panelterm"

func systemService(t *testing.T) (*Service, rpc.Caller) {
	t.Helper()
	if os.Geteuid() != 0 {
		t.Skip("needs root on a throwaway machine")
	}
	if _, err := os.Stat("/etc/pam.d/" + pamService); err != nil {
		t.Skip("needs Panel's /etc/pam.d/panel-terminal")
	}
	if _, err := lookupTest(testAccount); err != nil {
		run(t, "useradd", "--create-home", "--shell", "/bin/bash", "--groups", "users", testAccount)
	}
	home := "/home/" + testAccount
	for name, marker := range map[string]string{".bash_profile": "PROFILE_READ", ".bashrc": "RC_READ"} {
		line := "export " + marker + "=yes\n"
		if name == ".bash_profile" {
			line += ". ~/.bashrc\n"
		}
		if err := os.WriteFile(home+"/"+name, []byte(line), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	// A copy every account may run, as /opt/panel/current/bin is.
	self, _ := os.Executable()
	bin := "/usr/local/bin/panel-terminal-test"
	data, err := os.ReadFile(self)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(bin, data, 0o755); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Remove(bin) })
	// Something only the helper's environment has.
	t.Setenv("PANEL_HELPER_ONLY", "leak")
	s := &Service{
		StateDir: t.TempDir(), HelperBin: bin, Launch: SystemLauncher, OpenPTY: SystemPTY,
		Lookup: SystemAccount, Stat: SystemStat, TicketLive: func(string) bool { return true },
	}
	if err := s.saveSettings(protocol.TerminalSettings{Enabled: true, Admins: true, Accounts: []string{testAccount}, IdleMinutes: 30}); err != nil {
		t.Fatal(err)
	}
	return s, rpc.Caller{User: testAccount, Role: protocol.RoleViewer, Ticket: "t"}
}

func lookupTest(name string) (Account, error) { return SystemAccount(name) }

func run(t *testing.T, argv ...string) string {
	t.Helper()
	out, err := exec.Command(argv[0], argv[1:]...).CombinedOutput() // #nosec G204 -- test
	if err != nil {
		t.Fatalf("%v: %v\n%s", argv, err, out)
	}
	return string(out)
}

type session struct {
	t    *testing.T
	conn net.Conn
	out  *strings.Builder
	r    *bufio.Reader
}

func attachReal(t *testing.T, s *Service, c rpc.Caller, res protocol.TerminalOpenResult) *session {
	t.Helper()
	hj, err := s.Attach(context.Background(), c, protocol.TerminalAttachParams{ID: res.Terminal.ID, ResumeKey: res.ResumeKey})
	if err != nil {
		t.Fatal(err)
	}
	api, helper := net.Pipe()
	hj.Take(helper, bufio.NewReader(helper))
	return &session{t: t, conn: api, out: &strings.Builder{}, r: bufio.NewReader(api)}
}

// until reads output until it holds want.
func (s *session) until(want string) string {
	s.t.Helper()
	deadline := time.Now().Add(15 * time.Second)
	buf := make([]byte, 4096)
	for !strings.Contains(s.out.String(), want) {
		_ = s.conn.SetReadDeadline(deadline)
		n, err := s.r.Read(buf)
		s.out.Write(buf[:n])
		if err != nil {
			s.t.Fatalf("waiting for %q: %v\n%s", want, err, s.out.String())
		}
	}
	return s.out.String()
}

func (s *session) send(line string) {
	if _, err := s.conn.Write([]byte(line + "\n")); err != nil {
		s.t.Fatal(err)
	}
}

func TestRealShellRunsAsTheAccountWithItsLoginFiles(t *testing.T) {
	s, c := systemService(t)
	acct, _ := lookupTest(testAccount)
	res, err := s.Open(context.Background(), c, protocol.TerminalOpenParams{Mode: protocol.TerminalModeSelf, Cols: 100, Rows: 30, RemoteIp: "127.0.0.1"})
	if err != nil {
		t.Fatal(err)
	}
	sess := attachReal(t, s, c, res)
	sess.send(`echo "ID=$(id -u):$(id -g):$(id -G) ARG0=$0 PWD=$(pwd) P=$PROFILE_READ R=$RC_READ LEAK=${PANEL_HELPER_ONLY:-none} RT=$XDG_RUNTIME_DIR SIZE=$(stty size) END"`)
	out := sess.until(" END")
	want := fmt.Sprintf("ID=%d:%d:", acct.UID, acct.GID)
	for _, part := range []string{want, "ARG0=-bash", "PWD=/ ", "P=yes", "R=yes", "LEAK=none", "RT=/run/user/" + strconv.Itoa(int(acct.UID)), "SIZE=30 100"} {
		if !strings.Contains(out, part) {
			t.Errorf("missing %q in\n%s", part, out)
		}
	}
	if !strings.Contains(run(t, "who"), testAccount) {
		t.Error("the session isn't in who")
	}

	// A closed terminal leaves nothing of its session running.
	sess.send(`sleep 1000 & echo "BG=$! END2"`)
	out = sess.until(" END2")
	i := strings.Index(out, "BG=")
	pid, _ := strconv.Atoi(strings.Fields(out[i+3:])[0])
	if _, err := s.Close(context.Background(), c, protocol.TerminalCloseParams{ID: res.Terminal.ID}); err != nil {
		t.Fatal(err)
	}
	_, _ = io.Copy(io.Discard, sess.conn)
	deadline := time.Now().Add(KillGrace + 5*time.Second)
	for syscall.Kill(pid, 0) == nil {
		if time.Now().After(deadline) {
			t.Fatalf("the background job %d outlived its terminal", pid)
		}
		time.Sleep(100 * time.Millisecond)
	}
}

func TestRealReattachReplaysAndLogoutEnds(t *testing.T) {
	s, c := systemService(t)
	live := true
	s.TicketLive = func(string) bool { return live }
	res, err := s.Open(context.Background(), c, protocol.TerminalOpenParams{Mode: protocol.TerminalModeSelf, Cols: 80, Rows: 24, RemoteIp: "127.0.0.1"})
	if err != nil {
		t.Fatal(err)
	}
	first := attachReal(t, s, c, res)
	first.send("echo REPLAY-ME")
	first.until("REPLAY-ME\r\n")
	second := attachReal(t, s, c, res)
	second.until("REPLAY-ME")
	live = false
	s.TicketsChanged()
	second.until("the panel login ended")
	deadline := time.Now().Add(KillGrace + 5*time.Second)
	for {
		list, _ := s.List(context.Background(), c, rpc.NoParams{})
		if len(list.Terminals) == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("logout didn't end the terminal")
		}
		time.Sleep(100 * time.Millisecond)
	}
}
