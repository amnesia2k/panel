package recipes

import (
	"context"
	"errors"
	"io"
	"io/fs"
	"slices"
	"strings"
	"testing"
	"time"
)

// Real keys made with ssh-keygen; the fingerprints are what ssh-keygen -lf
// printed for them.
const (
	laptopKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDk/F0RZwWbP4cwhbjREvTYpsCMMqrMeSTYBu0tHm9wN alice@laptop"
	laptopFP  = "SHA256:noJ1jPogtAPYYqY9h6mFoSI0VbtqC0K53efLv5d9aKI"
	deskKey   = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAT/Jv0fPMVweW5KA1z1rD7wmc+i+80+bdV4cXXanGXX alice@desk"
	deskFP    = "SHA256:WwzUnCzJMI8nAhy/sTQby7ZqKA/Hs/pd7pGVbNErFEQ"
	rsaKey    = "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQCwG2b4QMgDg3AKSHnefGmCIXzvEB5SSmJBtVQtEInQ3/hO+W3U+DojPTQNLj+P/MxJtZVTvVngxJ/KBhmFAnF/8msXGk5E994oFG6BZvkmwbyUTWUtdGmtsIxJ+FtW2M+uBiC2M3k+QD8NA/EyWbhc7AGgVE353QgaHs1gME1e15PnGYDEBK/gOywpuEXfd8Sr0LW0OyNNLDMlI4dfSYp56wNBu8ZVtER7WKFdLMFqtoR/W3mURzujz3DDov/i/Qs5HoeZ+ixxFAoAyffq2TN5xi6ewCIH9iLcp9AaoJuSfG3MOyql5teFOBW5dwXf/n3PT3PWLlt5dkA5miHexSmkznesGUqrkra/ZMDkm4qiH0LNkG4qHcV9bBrup46w62k87ZtVSDzNQmDxjc6q+WgaA1C6InF1VMkeduDEARQut/RJdMXtG3l0A8aB2qZ5p56CXAIfgBueBQdWwsgMzfQg0fyfSNs8RwQ5aId7fOVgDdOEszUxumIO1dZs0TPSTiU= alice@laptop"
	rsaFP     = "SHA256:e/BjH/q7pEjISfW6jHnSnJ4eeDLCE9MsSP2KOp9Y2ok"
)

const aliceKeys = "/home/alice/.ssh/authorized_keys"

// sshMachine is a server with sshd: its answers come from the panel's
// file and a server-wide setting, the way sshd's Match blocks work.
type sshMachine struct {
	*stepMachine
	serverDefault string
	usable        map[string]bool
	logins        map[string][]KeyLogin
	added         map[string][]string
	listDir       map[string][]string
}

func newSSHMachine() *sshMachine {
	m := &sshMachine{stepMachine: newStepMachine(), serverDefault: "yes", usable: map[string]bool{},
		logins: map[string][]KeyLogin{}, added: map[string][]string{}, listDir: map[string][]string{}}
	m.users["alice"] = UserInfo{Exists: true, Home: "/home/alice", Groups: []string{"alice", "sudo"}}
	m.users["deploy"] = UserInfo{Exists: true, Home: "/home/deploy", Groups: []string{"deploy"}}
	m.admins = []string{"alice"}
	m.modes = map[string]fs.FileMode{}
	m.files["/etc/ssh/sshd_config"] = "Include /etc/ssh/sshd_config.d/*.conf\nPasswordAuthentication yes\n"
	return m
}

func (m *sshMachine) SSHEffective(_ context.Context, user string) (SSHSettings, error) {
	value := m.serverDefault
	if user != "" {
		if c := ParsePanelUsers(m.files[PanelUsersFile])[user]; c == PasswordLoginAllowed {
			value = "yes"
		} else if c == PasswordLoginNotAllowed {
			value = "no"
		}
	}
	return SSHSettings{"port": {"22"}, "passwordauthentication": {value}}, nil
}
func (m *sshMachine) PasswordUsable(_ context.Context, u string) (bool, error) {
	return m.usable[u], nil
}
func (m *sshMachine) KeyLoginsOf(_ context.Context, u string, since time.Time) ([]KeyLogin, error) {
	var out []KeyLogin
	for _, l := range m.logins[u] {
		if since.IsZero() || !l.At.Before(since) {
			out = append(out, l)
		}
	}
	return out, nil
}
func (m *sshMachine) SSHKeyLogins(_ context.Context, users []string) ([]string, error) {
	var out []string
	for _, u := range users {
		if len(m.logins[u]) > 0 {
			out = append(out, u)
		}
	}
	return out, nil
}
func (m *sshMachine) PanelAddedKeys(_ context.Context, u string) ([]string, error) {
	return m.added[u], nil
}
func (m *sshMachine) ListDir(_ context.Context, p string) ([]string, error) { return m.listDir[p], nil }

func (m *sshMachine) loggedIn(user, fp string, ago time.Duration) {
	m.logins[user] = append(m.logins[user], KeyLogin{User: user, Fingerprint: fp, From: "203.0.113.7", At: time.Now().Add(-ago)})
}

func blockedReason(t *testing.T, err error) string {
	t.Helper()
	var b *BlockedError
	if !errors.As(err, &b) {
		t.Fatalf("want blocked, got %v", err)
	}
	return b.Reason
}

func TestRenderPanelUsersClosesWithMatchAll(t *testing.T) {
	body := RenderPanelUsers(map[string]string{"deploy": PasswordLoginAllowed, "alice": PasswordLoginNotAllowed})
	want := "Match User alice\n    PasswordAuthentication no\n    KbdInteractiveAuthentication no\n" +
		"Match User deploy\n    PasswordAuthentication yes\nMatch all\n"
	if !strings.HasSuffix(body, want) {
		t.Fatalf("rendered:\n%s", body)
	}
	got := ParsePanelUsers(FileContent(sshUsersRecipe, Step{}, body))
	if len(got) != 2 || got["alice"] != PasswordLoginNotAllowed || got["deploy"] != PasswordLoginAllowed {
		t.Fatalf("parsed back %v", got)
	}
}

func TestWithoutKeyLinesKeepsEveryOtherByte(t *testing.T) {
	content := "# my keys\r\n" + laptopKey + "\r\n\r\nfrom=\"10.0.0.0/8\" " + deskKey + "\r\n" + rsaKey
	got, n := WithoutKeyLines(content, laptopFP)
	want := "# my keys\r\n\r\nfrom=\"10.0.0.0/8\" " + deskKey + "\r\n" + rsaKey
	if n != 1 || got != want {
		t.Fatalf("removed %d:\n%q", n, got)
	}
	keys := ParseAuthorizedKeys(content)
	if len(keys) != 3 || keys[1].Options != `from="10.0.0.0/8"` || keys[1].Fingerprint != deskFP || keys[2].Fingerprint != rsaFP || keys[0].Comment != "alice@laptop" {
		t.Fatalf("keys %+v", keys)
	}
}

func TestParseKeyLoginLinesReadsTheFingerprint(t *testing.T) {
	out := []byte("2026-03-01T14:02:11+0100 web-1 sshd[812]: Accepted publickey for alice from 203.0.113.7 port 51234 ssh2: ED25519 " + laptopFP + "\n" +
		"2026-03-01T14:03:00+0100 web-1 sshd[813]: Accepted password for bob from 203.0.113.8 port 1 ssh2\n")
	got := ParseKeyLoginLines(out)
	if len(got) != 1 || got[0].User != "alice" || got[0].From != "203.0.113.7" || got[0].Fingerprint != laptopFP || got[0].At.IsZero() {
		t.Fatalf("logins %+v", got)
	}
	if users := ParseKeyLogins(out); !slices.Equal(users, []string{"alice"}) {
		t.Fatalf("users %v", users)
	}
}

func TestMatchScopingAndWinningRule(t *testing.T) {
	m := newSSHMachine()
	m.listDir["/etc/ssh/sshd_config.d"] = []string{"50-cloud-init.conf", "60-admin.conf", "99-panel-users.conf"}
	m.files["/etc/ssh/sshd_config.d/50-cloud-init.conf"] = "PasswordAuthentication no\n"
	m.files["/etc/ssh/sshd_config.d/60-admin.conf"] = "Match User deploy,!alice\n  PasswordAuthentication yes\nMatch Address 10.0.0.0/8\n  X11Forwarding yes\n"
	m.files[PanelUsersFile] = FileContent(sshUsersRecipe, Step{}, RenderPanelUsers(map[string]string{"alice": PasswordLoginAllowed}))
	blocks, err := ReadMatchBlocks(context.Background(), m)
	if err != nil || len(blocks) != 4 {
		t.Fatalf("blocks %+v, %v", blocks, err)
	}
	if r := WinningRule(blocks, "deploy"); !strings.Contains(r, "60-admin.conf") {
		t.Fatalf("deploy: %q", r)
	}
	if r := WinningRule(blocks, "alice"); r != "" {
		t.Fatalf("alice: %q", r)
	}
	if !DependsOnPlace(blocks) {
		t.Fatal("Match Address not seen")
	}
	_, err = plan(t, "ssh-password-login", map[string]any{"username": "deploy", "mode": "not-allowed"}, m)
	if !strings.Contains(blockedReason(t, err), "60-admin.conf") {
		t.Fatal(err)
	}
}

func TestPasswordLoginOffNeedsAProvenKeyForAnAdmin(t *testing.T) {
	m := newSSHMachine()
	m.files[aliceKeys] = laptopKey + "\n"
	in := map[string]any{"username": "alice", "mode": "not-allowed"}
	if _, err := plan(t, "ssh-password-login", in, m); !strings.Contains(blockedReason(t, err), "last 7 days") {
		t.Fatal(err)
	}
	// A login with a key that isn't in the file proves nothing.
	m.loggedIn("alice", deskFP, time.Hour)
	if _, err := plan(t, "ssh-password-login", in, m); err == nil {
		t.Fatal("a login with another key passed the guard")
	}
	m.loggedIn("alice", laptopFP, time.Hour)
	p, err := plan(t, "ssh-password-login", in, m)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(kinds(p), []StepKind{StepFileWrite, StepServiceReload, StepSSHAccessCheck}) {
		t.Fatalf("changes %v", kinds(p))
	}
	if !strings.Contains(p.Changes[0].Content, "Match User alice\n    PasswordAuthentication no") || !strings.HasSuffix(p.Changes[0].Content, "Match all\n") {
		t.Fatalf("file:\n%s", p.Changes[0].Content)
	}
	check := p.Changes[2].Settings
	if check["alice"] != "no" || check[sshUnlistedCheck] != "yes" || len(check) != 2 {
		t.Fatalf("check %v", check)
	}
}

func TestPasswordLoginOffForAnAccountWithNoKeyNeedsConfirmation(t *testing.T) {
	m := newSSHMachine()
	in := map[string]any{"username": "deploy", "mode": "not-allowed"}
	_, err := plan(t, "ssh-password-login", in, m)
	var inputErrs InputErrors
	if !errors.As(err, &inputErrs) || inputErrs[0].Field != "confirm" {
		t.Fatalf("want a confirm error, got %v", err)
	}
	in["confirm"] = "deploy"
	p, err := plan(t, "ssh-password-login", in, m)
	if err != nil || len(p.Changes) != 3 {
		t.Fatalf("plan %v, %v", p, err)
	}
	// An admin with no key is never closed off, confirmed or not.
	_, err = plan(t, "ssh-password-login", map[string]any{"username": "alice", "mode": "not-allowed", "confirm": "alice"}, m)
	if !strings.Contains(blockedReason(t, err), "no SSH key") {
		t.Fatal(err)
	}
}

func TestPasswordLoginOnNeedsAUsablePassword(t *testing.T) {
	m := newSSHMachine()
	m.serverDefault = "no"
	in := map[string]any{"username": "deploy", "mode": "allowed"}
	if _, err := plan(t, "ssh-password-login", in, m); !strings.Contains(blockedReason(t, err), "no password") {
		t.Fatal(err)
	}
	m.usable["deploy"] = true
	p, err := plan(t, "ssh-password-login", in, m)
	if err != nil {
		t.Fatal(err)
	}
	warned := strings.Join(p.Warnings, "\n")
	if !strings.Contains(warned, "fail2ban") || !strings.Contains(warned, "ufw limit") {
		t.Fatalf("warnings %v", p.Warnings)
	}
	if p.Changes[2].Settings["deploy"] != "yes" || p.Changes[2].Settings[sshUnlistedCheck] != "no" {
		t.Fatalf("check %v", p.Changes[2].Settings)
	}
}

func TestBackToTheServerDefaultRemovesTheLastBlock(t *testing.T) {
	m := newSSHMachine()
	m.usable["deploy"] = true
	m.files[PanelUsersFile] = FileContent(sshUsersRecipe, Step{}, RenderPanelUsers(map[string]string{"deploy": PasswordLoginAllowed}))
	p, err := plan(t, "ssh-password-login", map[string]any{"username": "deploy", "mode": "default"}, m)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(kinds(p), []StepKind{StepFileRemove, StepServiceReload, StepSSHAccessCheck}) {
		t.Fatalf("changes %v", kinds(p))
	}
	again, err := plan(t, "ssh-password-login", map[string]any{"username": "deploy", "mode": "allowed"}, m)
	if err != nil || len(again.Changes) != 0 {
		t.Fatalf("already allowed: %v, %v", again, err)
	}
}

func TestPanelUsersFileWrittenByHandIsLeftAlone(t *testing.T) {
	m := newSSHMachine()
	m.files[PanelUsersFile] = "Match User deploy\n  PasswordAuthentication yes\n"
	_, err := plan(t, "ssh-password-login", map[string]any{"username": "deploy", "mode": "allowed"}, m)
	if !strings.Contains(blockedReason(t, err), "wasn't written by the panel") {
		t.Fatal(err)
	}
}

func TestRemovingTheLastKeyNeedsPasswordLogin(t *testing.T) {
	m := newSSHMachine()
	m.serverDefault = "no"
	m.users["deploy"] = UserInfo{Exists: true, Home: "/home/deploy"}
	m.files["/home/deploy/.ssh/authorized_keys"] = laptopKey + "\n"
	m.added["deploy"] = []string{KeyID(laptopKey)}
	in := map[string]any{"username": "deploy", "fingerprint": laptopFP}
	if _, err := plan(t, "ssh-key-remove", in, m); !strings.Contains(blockedReason(t, err), "last key") {
		t.Fatal(err)
	}
	// Turning password login on in the same change lets it go, password
	// change first, so the key only goes once sshd has said yes.
	m.usable["deploy"] = true
	in["allow_passwords"] = true
	p, err := plan(t, "ssh-key-remove", in, m)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(kinds(p), []StepKind{StepFileWrite, StepServiceReload, StepSSHAccessCheck, StepSSHKeyRemove}) {
		t.Fatalf("changes %v", kinds(p))
	}
	if p.Changes[3].Content != "" || p.Changes[3].Mode != "0644" {
		t.Fatalf("key file %q %s", p.Changes[3].Content, p.Changes[3].Mode)
	}
}

func TestRemovingAKeyPanelDidntAddNeedsConfirmation(t *testing.T) {
	m := newSSHMachine()
	m.files[aliceKeys] = laptopKey + "\n" + deskKey + "\n"
	m.modes[aliceKeys] = 0o600
	m.loggedIn("alice", deskFP, time.Hour)
	in := map[string]any{"username": "alice", "fingerprint": laptopFP}
	_, err := plan(t, "ssh-key-remove", in, m)
	var inputErrs InputErrors
	if !errors.As(err, &inputErrs) || inputErrs[0].Field != "confirm" {
		t.Fatalf("want a confirm error, got %v", err)
	}
	in["confirm"] = "alice"
	p, err := plan(t, "ssh-key-remove", in, m)
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Changes) != 1 || p.Changes[0].Content != deskKey+"\n" || p.Changes[0].Mode != "0600" || p.Changes[0].User != "alice" {
		t.Fatalf("plan %+v", p.Changes)
	}
	// Removed already: nothing to do, so the job's final check passes.
	m.files[aliceKeys] = deskKey + "\n"
	again, err := plan(t, "ssh-key-remove", in, m)
	if err != nil || len(again.Changes) != 0 {
		t.Fatalf("again %v, %v", again, err)
	}
}

func TestRemovingAKeyUsedTodayWarns(t *testing.T) {
	m := newSSHMachine()
	m.files[aliceKeys] = laptopKey + "\n" + deskKey + "\n"
	m.added["alice"] = []string{KeyID(laptopKey)}
	m.loggedIn("alice", laptopFP, 2*time.Hour)
	m.loggedIn("alice", deskFP, 3*time.Hour)
	m.usable["alice"] = true
	p, err := plan(t, "ssh-key-remove", map[string]any{"username": "alice", "fingerprint": laptopFP}, m)
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Warnings) != 1 || !strings.Contains(p.Warnings[0], "203.0.113.7") {
		t.Fatalf("warnings %v", p.Warnings)
	}
}

func TestNoChangeLeavesNoAdminAbleToSSHIn(t *testing.T) {
	// alice is the only admin. Her password is locked, so the key she logs
	// in with is her only way in; her other key has never logged in.
	m := newSSHMachine()
	m.files[aliceKeys] = laptopKey + "\n" + deskKey + "\n"
	m.added["alice"] = []string{KeyID(laptopKey)}
	m.loggedIn("alice", laptopFP, 48*time.Hour)
	_, err := plan(t, "ssh-key-remove", map[string]any{"username": "alice", "fingerprint": laptopFP}, m)
	if !strings.Contains(blockedReason(t, err), "no admin could log in") {
		t.Fatal(err)
	}
	// A second admin who can log in makes it safe.
	m.users["bob"] = UserInfo{Exists: true, Home: "/home/bob", Groups: []string{"sudo"}}
	m.admins = append(m.admins, "bob")
	m.usable["bob"] = true
	if _, err := plan(t, "ssh-key-remove", map[string]any{"username": "alice", "fingerprint": laptopFP}, m); err != nil {
		t.Fatal(err)
	}
}

func TestRootIsNeverATarget(t *testing.T) {
	m := newSSHMachine()
	_, err := plan(t, "ssh-password-login", map[string]any{"username": "root", "mode": "allowed"}, m)
	var inputErrs InputErrors
	if !errors.As(err, &inputErrs) {
		t.Fatalf("root: %v", err)
	}
}

func TestSecureSSHSaysWhoStaysAllowed(t *testing.T) {
	m := newSSHMachine()
	m.files[PanelUsersFile] = FileContent(sshUsersRecipe, Step{}, RenderPanelUsers(map[string]string{"deploy": PasswordLoginAllowed}))
	m.loggedIn("alice", laptopFP, time.Hour)
	p, err := plan(t, "ssh-hardening", map[string]any{"block_root": false, "disable_passwords": true}, m)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(strings.Join(p.Warnings, "\n"), "stays allowed for deploy") {
		t.Fatalf("warnings %v", p.Warnings)
	}
}

func TestAccessCheckFailsOnAWrongAnswer(t *testing.T) {
	m := newSSHMachine()
	a := &Applier{Exec: &recorder{}, Probe: m}
	c := Change{Kind: StepSSHAccessCheck, Settings: map[string]string{"alice": "no", sshUnlistedCheck: "yes"}}
	if _, err := a.Apply(context.Background(), c, io.Discard); err == nil || !strings.Contains(err.Error(), "alice") {
		t.Fatalf("err %v", err)
	}
	m.files[PanelUsersFile] = RenderPanelUsers(map[string]string{"alice": PasswordLoginNotAllowed})
	if _, err := a.Apply(context.Background(), c, io.Discard); err != nil {
		t.Fatal(err)
	}
}

func TestFingerprintAndConfirmInputs(t *testing.T) {
	fp := Input{Name: "fp", Label: "x", Type: InputFingerprint}
	if _, err := fp.Coerce(laptopFP); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []any{"SHA256:short", "MD5:aa", laptopFP + "x", 3} {
		if _, err := fp.Coerce(bad); err == nil {
			t.Errorf("%v accepted", bad)
		}
	}
	confirm := Input{Name: "c", Label: "x", Type: InputConfirm}
	if v, err := confirm.Coerce(nil); err != nil || v != "" {
		t.Fatalf("empty: %v %v", v, err)
	}
	if _, err := confirm.Coerce("Alice; rm"); err == nil {
		t.Fatal("bad confirmation accepted")
	}
}
