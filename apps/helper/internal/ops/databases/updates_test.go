package databases

import (
	"context"
	"os"
	"strings"
	"testing"

	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

func TestCompareDebianVersionsLikeDpkg(t *testing.T) {
	cases := []struct {
		a, b string
		want int
	}{
		{"16.4-1.pgdg24.04+1", "16.3-1.pgdg24.04+1", 1},
		{"5:7.0.15-1~deb12u1", "5:7.0.15-1~deb12u2", -1},
		{"5:7.0.15-1~deb12u1", "5:7.0.15-1", -1}, // ~ sorts before the end
		{"1:10.11.6-0+deb12u1", "1:10.11.11-0+deb12u1", -1},
		{"2:1.0", "1:9.9", 1}, // epoch first
		{"9.0.1", "9.0.1", 0},
		{"1.0a", "1.0", 1},
		{"1.0.010", "1.0.9", 1},
	}
	for _, c := range cases {
		if got := CompareDebianVersions(c.a, c.b); got != c.want {
			t.Errorf("compare(%q, %q) = %d, want %d", c.a, c.b, got, c.want)
		}
	}
}

func TestUpdatesListOnlyNewerPackagesOfPanelInstalledEngines(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(root+"/var/lib/dpkg", 0o755); err != nil {
		t.Fatal(err)
	}
	status := strings.Join([]string{
		"Package: postgresql-16\nStatus: install ok installed\nVersion: 16.3-1.pgdg24.04+1\n",
		"Package: postgresql-client-16\nStatus: install ok installed\nVersion: 16.3-1.pgdg24.04+1\n",
		"Package: redis-server\nStatus: install ok installed\nVersion: 5:7.0.15-1~deb12u1\n",
		"Package: mariadb-server\nStatus: install ok installed\nVersion: 1:10.11.6-0+deb12u1\n",
	}, "\n")
	if err := os.WriteFile(root+dpkgStatus, []byte(status), 0o644); err != nil {
		t.Fatal(err)
	}
	var asked []string
	s := &Service{
		Root: root,
		PanelInstalled: func() map[protocol.DatabaseEngine]bool {
			// MariaDB is on the server but the panel didn't install it.
			return map[protocol.DatabaseEngine]bool{protocol.DatabaseEnginePostgresql: true, protocol.DatabaseEngineRedis: true}
		},
		AptPolicy: func(_ context.Context, names []string) ([]byte, error) {
			asked = names
			return []byte("postgresql-16:\n  Installed: 16.3-1.pgdg24.04+1\n  Candidate: 16.4-1.pgdg24.04+1\n" +
				"redis-server:\n  Installed: 5:7.0.15-1~deb12u1\n  Candidate: 5:7.0.15-1~deb12u1\n"), nil
		},
	}
	res, err := s.Updates(context.Background(), rpc.Caller{}, rpc.NoParams{})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(asked, " ") != "postgresql-16 redis-server" {
		t.Fatalf("asked apt about %v", asked)
	}
	if len(res.Updates) != 1 {
		t.Fatalf("updates %+v", res.Updates)
	}
	u := res.Updates[0]
	if u.Engine != protocol.DatabaseEnginePostgresql || u.Package != "postgresql-16" || u.Candidate != "16.4-1.pgdg24.04+1" || !u.SameMajor {
		t.Fatalf("update %+v", u)
	}
	// No apt: nothing newer, not an error.
	s.AptPolicy = func(context.Context, []string) ([]byte, error) { return nil, os.ErrNotExist }
	if res, err := s.Updates(context.Background(), rpc.Caller{}, rpc.NoParams{}); err != nil || len(res.Updates) != 0 {
		t.Fatalf("without apt: %v %+v", err, res)
	}
}
