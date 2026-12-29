package explorer

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"panel/helper/internal/audit"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

func TestLockedPathsAreNeverShown(t *testing.T) {
	s := &Service{StateDir: "/var/lib/panel"}
	for _, p := range []string{"/var/lib/panel/totp", "/var/lib/panel/totp/alice", "/var/lib/panel/api/panel.db", "/var/lib/panel/claim-token", "/var/lib/panel/uploads/x", "/run/panel/helper.sock"} {
		if !s.locked(p) {
			t.Errorf("locked(%q) = false, want true", p)
		}
	}
	for _, p := range []string{"/var/lib/panel", "/var/lib/panel/audit.log", "/var/lib/panelx", "/run", "/etc/panel/config.toml"} {
		if s.locked(p) {
			t.Errorf("locked(%q) = true, want false", p)
		}
	}
}

func TestPanelOwnFoldersRefuseWrites(t *testing.T) {
	s := &Service{StateDir: "/var/lib/panel"}
	for _, p := range []string{"/etc/panel", "/etc/panel/config.toml", "/opt/panel/current", "/var/lib/panel/audit.log"} {
		if !s.panelOwn(p) {
			t.Errorf("panelOwn(%q) = false", p)
		}
	}
	if s.panelOwn("/etc/panels") || s.panelOwn("/opt") {
		t.Error("panelOwn matched a sibling or parent")
	}
}

func TestSecretFiles(t *testing.T) {
	s := &Service{StateDir: "/var/lib/panel"}
	secret := []string{
		"/etc/shadow", "/etc/gshadow", "/etc/panel/config.toml", "/etc/ssh/ssh_host_ed25519_key",
		"/home/alice/.ssh/id_ed25519", "/root/.ssh/id_rsa", "/etc/ssl/private/site.key",
		"/var/www/app/.env", "/var/lib/panel/dumps/x.sql.gz", "/var/lib/panel/file-backups/explorer/a/b",
	}
	for _, p := range secret {
		if !s.isSecret(p) {
			t.Errorf("isSecret(%q) = false", p)
		}
	}
	plain := []string{
		"/etc/passwd", "/etc/ssh/ssh_host_ed25519_key.pub", "/etc/ssh/sshd_config", "/home/alice/.ssh/authorized_keys",
		"/home/alice/.ssh/known_hosts", "/home/alice/.ssh/id_ed25519.pub", "/etc/nginx/nginx.conf", "/var/log/syslog",
	}
	for _, p := range plain {
		if s.isSecret(p) {
			t.Errorf("isSecret(%q) = true", p)
		}
	}
}

func TestProtectedPaths(t *testing.T) {
	protected := []string{"/", "/etc", "/usr", "/boot/grub/grub.cfg", "/etc/ssh/sshd_config", "/etc/sudoers", "/etc/sudoers.d/90-admins", "/etc/pam.d/sshd", "/etc/fstab", "/etc/passwd", "/usr/bin/ls"}
	for _, p := range protected {
		if protectedReason(p) == "" {
			t.Errorf("protectedReason(%q) is empty", p)
		}
	}
	free := []string{"/etc/nginx/nginx.conf", "/var/www/app/index.html", "/home/alice/notes.txt", "/etc/hosts", "/etc/sshd"}
	for _, p := range free {
		if why := protectedReason(p); why != "" {
			t.Errorf("protectedReason(%q) = %q, want none", p, why)
		}
	}
}

func TestHoldsProtectedCatchesParents(t *testing.T) {
	s := &Service{StateDir: "/var/lib/panel"}
	for _, p := range []string{"/", "/var", "/var/lib", "/etc", "/lib/systemd"} {
		if !s.holdsProtected(p) {
			t.Errorf("holdsProtected(%q) = false: a recursive change would reach a protected path", p)
		}
	}
	for _, p := range []string{"/var/www/app", "/home/alice", "/var/log/nginx"} {
		if s.holdsProtected(p) {
			t.Errorf("holdsProtected(%q) = true", p)
		}
	}
}

func TestCheckForConfigs(t *testing.T) {
	cases := map[string]string{
		"/etc/ssh/sshd_config":                 "sshd -t",
		"/etc/ssh/sshd_config.d/50-panel.conf": "sshd -t",
		"/etc/nginx/sites-available/app":       "nginx -t",
		"/etc/nginx/nginx.conf":                "nginx -t",
		"/etc/ssh/ssh_config":                  " ",
		"/etc/hosts":                           " ",
	}
	for p, want := range cases {
		if got := checkName(checkFor(p)); strings.TrimSpace(got) != strings.TrimSpace(want) {
			t.Errorf("checkFor(%q) = %q, want %q", p, got, want)
		}
	}
}

func TestConfirmedNeedsTheName(t *testing.T) {
	if !confirmed("/etc/ssh/sshd_config", "sshd_config") || !confirmed("/etc/ssh/sshd_config", "/etc/ssh/sshd_config") {
		t.Error("the file's name or full path should confirm")
	}
	if confirmed("/etc/ssh/sshd_config", "") || confirmed("/etc/ssh/sshd_config", "yes") || confirmed("/etc/ssh/sshd_config", "ssh") {
		t.Error("anything else must not confirm")
	}
}

func TestTmpNote(t *testing.T) {
	if noteFor("/tmp") == "" || noteFor("/var/tmp/x") == "" {
		t.Error("the private /tmp note is missing")
	}
	if noteFor("/tmpfoo") != "" || noteFor("/etc") != "" {
		t.Error("note shown outside /tmp")
	}
}

func TestAppFolderOfUsesTheAppsList(t *testing.T) {
	s := &Service{AppFolders: func(context.Context) ([]string, error) {
		return []string{"/opt/app", "/opt/app/web", "/"}, nil
	}}
	if got := s.appFolderOf(context.Background(), "/opt/app/web/src/a.ts"); got != "/opt/app/web" {
		t.Errorf("appFolderOf = %q, want the deepest app folder", got)
	}
	if got := s.appFolderOf(context.Background(), "/etc/hosts"); got != "" {
		t.Errorf("appFolderOf(/etc/hosts) = %q, want none (/ is never an app folder)", got)
	}
}

// fakeAccounts is a Lookup with fixed accounts.
func fakeAccounts(accounts ...Account) func(string) (Account, error) {
	return func(name string) (Account, error) {
		for _, a := range accounts {
			if a.Name == name {
				return a, nil
			}
		}
		return Account{}, errors.New("no such user")
	}
}

func TestViewAsRootNeedsItSwitchedOn(t *testing.T) {
	now := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	var events []audit.Event
	s := &Service{
		Now:    func() time.Time { return now },
		Lookup: fakeAccounts(Account{Name: "alice", UID: 1000, GID: 1000}),
		Audit:  func(e audit.Event) { events = append(events, e) },
	}
	admin := rpc.Caller{User: "alice", Role: protocol.RoleAdmin, Ticket: "t1"}

	if _, err := s.actor(admin, protocol.FilesModeRoot); !isCode(err, protocol.RpcErrorCodeForbidden) {
		t.Fatalf("root mode while off: err = %v, want forbidden", err)
	}
	a, err := s.actor(admin, protocol.FilesModeSelf)
	if err != nil || a.root() || a.cred.UID != 1000 {
		t.Fatalf("self mode = %+v, %v; want alice", a, err)
	}

	if _, err := s.RootOn(context.Background(), admin, rpc.NoParams{}); err != nil {
		t.Fatal(err)
	}
	if a, err := s.actor(admin, protocol.FilesModeRoot); err != nil || !a.root() {
		t.Fatalf("root mode while on = %+v, %v", a, err)
	}
	// Another session of the same account is not switched on.
	if _, err := s.actor(rpc.Caller{User: "alice", Role: protocol.RoleAdmin, Ticket: "t2"}, protocol.FilesModeRoot); err == nil {
		t.Fatal("View as root leaked to another session")
	}
	// A viewer never gets it, even with the ticket.
	if _, err := s.actor(rpc.Caller{User: "alice", Role: protocol.RoleViewer, Ticket: "t1"}, protocol.FilesModeRoot); err == nil {
		t.Fatal("a viewer acted as root")
	}
	st := s.rootStatus(admin)
	if !st.On || st.SecondsLeft != int(RootWindow.Seconds()) {
		t.Fatalf("status = %+v", st)
	}

	now = now.Add(RootWindow)
	if _, err := s.actor(admin, protocol.FilesModeRoot); err == nil {
		t.Fatal("View as root outlived its 15 minutes")
	}

	if _, err := s.RootOn(context.Background(), admin, rpc.NoParams{}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.RootOff(context.Background(), admin, rpc.NoParams{}); err != nil {
		t.Fatal(err)
	}
	if s.rootIsOn(admin) {
		t.Fatal("still on after RootOff")
	}
	var actions []string
	for _, e := range events {
		actions = append(actions, e.Action)
	}
	if got := strings.Join(actions, ","); got != "files.rootOn,files.rootOn,files.rootOff" {
		t.Fatalf("audit = %s", got)
	}
}

func TestRootAccountIsAlwaysRoot(t *testing.T) {
	s := &Service{Lookup: fakeAccounts(Account{Name: "root"})}
	c := rpc.Caller{User: "root", Role: protocol.RoleAdmin}
	if a, err := s.actor(c, protocol.FilesModeSelf); err != nil || !a.root() {
		t.Fatalf("root's own actor = %+v, %v", a, err)
	}
	if st := s.rootStatus(c); !st.On || !st.Always {
		t.Fatalf("root status = %+v", st)
	}
}

func TestSecretNeedsAFreshPassword(t *testing.T) {
	now := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	s := &Service{Now: func() time.Time { return now }}
	if err := s.needsPassword(rpc.Caller{LastAuthAt: now.Add(-time.Minute)}, "/etc/shadow", "open"); err != nil {
		t.Fatalf("fresh password refused: %v", err)
	}
	if err := s.needsPassword(rpc.Caller{LastAuthAt: now.Add(-time.Hour)}, "/etc/shadow", "open"); !isCode(err, protocol.RpcErrorCodeReauthRequired) {
		t.Fatalf("old password: err = %v, want reauth_required", err)
	}
}

func isCode(err error, code protocol.RpcErrorCode) bool {
	var e *rpc.Error
	return errors.As(err, &e) && e.Code == code
}
