package recipes

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func TestPeople(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "etc"), 0o755); err != nil {
		t.Fatal(err)
	}
	passwd := "root:x:0:0:root:/root:/bin/bash\n" +
		"www-data:x:33:33:www-data:/var/www:/usr/sbin/nologin\n" +
		"ola:x:1000:1000:Ola:/home/ola:/bin/bash\n" +
		"deploy:x:1001:1001::/home/deploy:/bin/bash\n" +
		"nobody:x:65534:65534:nobody:/nonexistent:/usr/sbin/nologin\n"
	group := "root:x:0:\nsudo:x:27:ola\nola:x:1000:\ndeploy:x:1001:\n"
	for name, body := range map[string]string{"passwd": passwd, "group": group} {
		if err := os.WriteFile(filepath.Join(root, "etc", name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	got, err := SystemProber{Root: root, AdminGroups: []string{"sudo"}}.People(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	// Root, services and nobody are left out; the admin is marked.
	want := []Person{{Name: "deploy"}, {Name: "ola", Admin: true}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v, want %+v", got, want)
	}
}
