package files

import (
	"context"
	"io/fs"
	"testing"
	"time"

	"panel/helper/internal/protocol"
	"panel/helper/internal/recipes"
	"panel/helper/internal/rpc"
)

func TestIsSecret(t *testing.T) {
	for _, p := range []string{".env", "api/.env", ".env.production", ".git/config", "certs/server.pem", "tls.key", "id_ed25519", "auth.json"} {
		if !IsSecret(p) {
			t.Errorf("%s isn't secret", p)
		}
	}
	for _, p := range []string{".env.example", ".env.sample", "src/main.ts", "config/keys.ts", "package.json", "git/config"} {
		if IsSecret(p) {
			t.Errorf("%s is secret", p)
		}
	}
}

// machine has only /var/www/api as a folder.
type machine struct{ recipes.BaseProber }

func (machine) DirExists(_ context.Context, p string) (bool, error)        { return p == "/var/www/api", nil }
func (machine) InstalledPackages(context.Context) (map[string]bool, error) { return nil, nil }
func (machine) Timezone(context.Context) (string, error)                   { return "UTC", nil }
func (machine) UnitEnabled(context.Context, string) (bool, error)          { return false, nil }
func (machine) ReadFile(context.Context, string) ([]byte, fs.FileMode, bool, error) {
	return nil, 0, false, nil
}

func TestRefusesBeforeReading(t *testing.T) {
	now := time.Now()
	s := &Service{Probe: machine{}, Now: func() time.Time { return now }}
	ctx := context.Background()
	for name, p := range map[string]protocol.FilesListParams{
		"outside the app roots": {Dir: "/etc", Path: ""},
		"not clean":             {Dir: "/var/www/api/../../etc", Path: ""},
		"escaping path":         {Dir: "/var/www/api", Path: "../../etc"},
		"absolute path":         {Dir: "/var/www/api", Path: "/etc/shadow"},
	} {
		if _, err := s.List(ctx, rpc.Caller{}, p); err == nil {
			t.Errorf("%s: listed", name)
		}
	}
	_, err := s.Read(ctx, rpc.Caller{LastAuthAt: now.Add(-time.Hour)}, protocol.FilesReadParams{Dir: "/var/www/api", Path: ".env"})
	if rpcErr, ok := err.(*rpc.Error); !ok || rpcErr.Code != protocol.RpcErrorCodeReauthRequired {
		t.Fatalf(".env without a fresh password: %v", err)
	}
}
