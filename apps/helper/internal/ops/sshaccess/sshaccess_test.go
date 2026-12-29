package sshaccess

import (
	"context"
	"io/fs"
	"testing"
	"time"

	"panel/helper/internal/protocol"
	"panel/helper/internal/recipes"
	"panel/helper/internal/rpc"
)

const (
	laptopKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDk/F0RZwWbP4cwhbjREvTYpsCMMqrMeSTYBu0tHm9wN alice@laptop"
	laptopFP  = "SHA256:noJ1jPogtAPYYqY9h6mFoSI0VbtqC0K53efLv5d9aKI"
	hostKey   = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAT/Jv0fPMVweW5KA1z1rD7wmc+i+80+bdV4cXXanGXX root@web-1"
	hostFP    = "SHA256:WwzUnCzJMI8nAhy/sTQby7ZqKA/Hs/pd7pGVbNErFEQ"
)

type fakeSSH struct {
	recipes.BaseProber
	files  map[string]string
	logins []recipes.KeyLogin
}

func (f fakeSSH) ReadFile(_ context.Context, p string) ([]byte, fs.FileMode, bool, error) {
	c, ok := f.files[p]
	return []byte(c), 0o644, ok, nil
}
func (fakeSSH) InstalledPackages(context.Context) (map[string]bool, error) { return nil, nil }
func (fakeSSH) Timezone(context.Context) (string, error)                   { return "UTC", nil }
func (fakeSSH) UnitEnabled(context.Context, string) (bool, error)          { return false, nil }
func (fakeSSH) User(_ context.Context, n string) (recipes.UserInfo, error) {
	switch n {
	case "alice", "bob":
		return recipes.UserInfo{Exists: true, Home: "/home/" + n}, nil
	case "root":
		return recipes.UserInfo{Exists: true, Home: "/root", System: true}, nil
	}
	return recipes.UserInfo{}, nil
}
func (fakeSSH) People(context.Context) ([]recipes.Person, error) {
	return []recipes.Person{{Name: "alice", Admin: true}, {Name: "bob"}}, nil
}
func (fakeSSH) SSHEffective(_ context.Context, user string) (recipes.SSHSettings, error) {
	value := "no"
	if user == "bob" {
		value = "yes"
	}
	return recipes.SSHSettings{"port": {"22", "2222"}, "passwordauthentication": {value}, "hostkey": {"/etc/ssh/ssh_host_ed25519_key"}}, nil
}
func (f fakeSSH) KeyLoginsOf(context.Context, string, time.Time) ([]recipes.KeyLogin, error) {
	return f.logins, nil
}
func (fakeSSH) PanelAddedKeys(context.Context, string) ([]string, error) {
	return []string{recipes.KeyID(laptopKey)}, nil
}

func newService() *Service {
	at := time.Date(2026, 3, 1, 14, 2, 0, 0, time.UTC)
	return &Service{
		Probe: fakeSSH{
			files: map[string]string{
				"/home/alice/.ssh/authorized_keys":           laptopKey + "\n",
				"/etc/ssh/ssh_host_ed25519_key.pub":          hostKey + "\n",
				"/etc/ssh/sshd_config.d/99-panel-users.conf": "# Managed by Panel\nMatch User bob\n    PasswordAuthentication yes\nMatch all\n",
			},
			logins: []recipes.KeyLogin{{User: "alice", Fingerprint: laptopFP, From: "203.0.113.7", At: at}},
		},
		Now: func() time.Time { return at.Add(time.Hour) },
	}
}

func TestKeysAreYoursOrAnAdmins(t *testing.T) {
	s := newService()
	ctx := context.Background()
	if _, err := s.Keys(ctx, rpc.Caller{User: "bob", Role: protocol.RoleViewer}, protocol.SshKeysParams{User: "alice"}); err == nil {
		t.Fatal("a viewer read another account's keys")
	}
	got, err := s.Keys(ctx, rpc.Caller{User: "alice", Role: protocol.RoleViewer}, protocol.SshKeysParams{User: "alice"})
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Keys) != 1 || got.Keys[0].Fingerprint != laptopFP || !got.Keys[0].AddedByPanel || got.Keys[0].LastUsedFrom == nil {
		t.Fatalf("keys %+v", got.Keys)
	}
	if _, err := s.Keys(ctx, rpc.Caller{User: "root", Role: protocol.RoleAdmin}, protocol.SshKeysParams{User: "root"}); err == nil {
		t.Fatal("root's keys listed")
	}
}

func TestKeyLoginCheck(t *testing.T) {
	s := newService()
	caller := rpc.Caller{User: "alice", Role: protocol.RoleViewer}
	got, err := s.KeyLoginCheck(context.Background(), caller, protocol.SshKeyLoginCheckParams{User: "alice", Fingerprint: laptopFP})
	if err != nil || !got.Found || *got.From != "203.0.113.7" {
		t.Fatalf("got %+v, %v", got, err)
	}
	later := time.Date(2026, 3, 1, 15, 0, 0, 0, time.UTC)
	got, err = s.KeyLoginCheck(context.Background(), caller, protocol.SshKeyLoginCheckParams{User: "alice", Fingerprint: laptopFP, Since: &later})
	if err != nil || got.Found {
		t.Fatalf("a login before the key was added counted: %+v, %v", got, err)
	}
}

func TestAccessShowsEachAccountAndTheHostKeys(t *testing.T) {
	s := newService()
	got, err := s.Access(context.Background(), rpc.Caller{User: "alice", Role: protocol.RoleAdmin}, rpc.NoParams{})
	if err != nil {
		t.Fatal(err)
	}
	if !got.Installed || got.ServerDefault || len(got.Ports) != 2 || len(got.HostKeys) != 1 || got.HostKeys[0].Fingerprint != hostFP {
		t.Fatalf("access %+v", got)
	}
	if len(got.Accounts) != 2 || got.Accounts[1].Choice != protocol.SshPasswordChoiceAllowed || !got.Accounts[1].PasswordLogin || got.Accounts[0].Keys != 1 {
		t.Fatalf("accounts %+v", got.Accounts)
	}
	mine, err := s.Access(context.Background(), rpc.Caller{User: "bob", Role: protocol.RoleViewer}, rpc.NoParams{})
	if err != nil || len(mine.Accounts) != 1 || mine.Accounts[0].User != "bob" {
		t.Fatalf("viewer sees %+v, %v", mine.Accounts, err)
	}
}
