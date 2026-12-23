package apps

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"panel/helper/internal/protocol"
	"panel/helper/internal/recipes"
	"panel/helper/internal/rpc"
)

type machine struct {
	recipes.BaseProber
	out   string
	err   error
	files map[string]string
	argv  []string
}

func (m *machine) User(context.Context, string) (recipes.UserInfo, error) {
	return recipes.UserInfo{Exists: true, Home: "/home/alice"}, nil
}
func (m *machine) RunAsUser(_ context.Context, _ string, _ []string, argv []string, _ []byte) ([]byte, error) {
	m.argv = argv
	return []byte(m.out), m.err
}
func (m *machine) ReadFile(_ context.Context, p string) ([]byte, os.FileMode, bool, error) {
	c, ok := m.files[p]
	return []byte(c), 0o600, ok, nil
}
func (m *machine) InstalledPackages(context.Context) (map[string]bool, error) { return nil, nil }
func (m *machine) Timezone(context.Context) (string, error)                   { return "UTC", nil }
func (m *machine) UnitEnabled(context.Context, string) (bool, error)          { return false, nil }

func TestAccessListsBranchesOrExplains(t *testing.T) {
	m := &machine{files: map[string]string{"/home/alice/.ssh/panel_shop.pub": "ssh-ed25519 AAAA"},
		out: "ref: refs/heads/main\tHEAD\nabc\tHEAD\nabc\trefs/heads/main\ndef\trefs/heads/dev\n"}
	s := &Service{Probe: m}
	p := protocol.GitAccessParams{App: "shop", User: "alice", Repo: "git@github.com:acme/shop.git"}
	res, err := s.Access(context.Background(), rpc.Caller{}, p)
	if err != nil || !res.Ok || len(res.Branches) != 2 || res.DefaultBranch == nil || *res.DefaultBranch != "main" {
		t.Fatalf("%+v %v", res, err)
	}
	m.err = &recipes.CommandError{Command: "git", Code: 128, Output: "Permission denied (publickey)."}
	m.out = ""
	res, err = s.Access(context.Background(), rpc.Caller{}, p)
	if err != nil || res.Ok || res.Message == nil || !strings.Contains(*res.Message, "deploy key") {
		t.Fatalf("%+v %v", res, err)
	}
	delete(m.files, "/home/alice/.ssh/panel_shop.pub")
	if res, _ := s.Access(context.Background(), rpc.Caller{}, p); res.Message == nil || !strings.Contains(*res.Message, "create it first") {
		t.Fatalf("no key: %+v", res)
	}
}

func TestWebhookChecksTheSecret(t *testing.T) {
	dir := t.TempDir()
	s := &Service{Probe: &machine{files: map[string]string{}}, StateDir: dir}
	if err := os.MkdirAll(filepath.Join(dir, "apps"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "apps", "shop.hook"), []byte("s3cret"), 0o600); err != nil {
		t.Fatal(err)
	}
	body := `{"ref":"refs/heads/main"}`
	mac := hmac.New(sha256.New, []byte("s3cret"))
	mac.Write([]byte(body))
	good := "sha256=" + hex.EncodeToString(mac.Sum(nil))
	bad := "sha256=" + strings.Repeat("0", 64)
	tok := "s3cret"
	for name, p := range map[string]protocol.AppsWebhookParams{
		"bad signature": {Name: "shop", Body: body, Signature: &bad},
		"no signature":  {Name: "shop", Body: body},
		"unknown app":   {Name: "other", Body: body, Signature: &good},
	} {
		_, err := s.Webhook(context.Background(), rpc.Caller{}, p)
		var rpcErr *rpc.Error
		if !errors.As(err, &rpcErr) || rpcErr.Code != protocol.RpcErrorCodeForbidden {
			t.Errorf("%s: %v", name, err)
		}
	}
	// A valid signature gets past the check; the app has no record here.
	for _, p := range []protocol.AppsWebhookParams{{Name: "shop", Body: body, Signature: &good}, {Name: "shop", Body: body, Token: &tok}} {
		_, err := s.Webhook(context.Background(), rpc.Caller{}, p)
		var rpcErr *rpc.Error
		if !errors.As(err, &rpcErr) || rpcErr.Code != protocol.RpcErrorCodeNotFound {
			t.Errorf("valid secret: %v", err)
		}
	}
}

func TestHostKeyIsPinnedForKnownHosts(t *testing.T) {
	s := &Service{Probe: &machine{}}
	res, err := s.HostKey(context.Background(), rpc.Caller{}, protocol.GitHostKeyParams{Repo: "git@gitlab.com:a/b.git", User: "alice"})
	if err != nil || !res.Pinned {
		t.Fatalf("%+v %v", res, err)
	}
	m := &machine{err: &recipes.CommandError{Code: 1}}
	s = &Service{Probe: m}
	// Not in known_hosts: ssh-keygen -F fails, then keyscan (same fake) has nothing.
	if _, err := s.HostKey(context.Background(), rpc.Caller{}, protocol.GitHostKeyParams{Repo: "git@git.example.com:a/b.git", User: "alice"}); err == nil {
		t.Fatal("a host with no key was accepted")
	}
}
