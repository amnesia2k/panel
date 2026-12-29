package explorer

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"panel/helper/internal/protocol"
)

func TestDescribe(t *testing.T) {
	cases := []struct {
		name string
		head string
		want string
	}{
		{"deploy.sh", "#!/bin/bash\necho hi\n", "script (/bin/bash)"},
		{"notes.txt", "hello\n", "ASCII text"},
		{"menu.txt", "café\n", "UTF-8 text"},
		{"blob", "a\x00b", "binary data"},
		{"empty", "", "empty, or not readable as this account"},
		{"logo.png", "\x89PNG\r\n\x1a\n0000", "PNG image"},
	}
	for _, c := range cases {
		if got := describe(protocol.FilesKindFile, "", c.name, []byte(c.head)); !strings.Contains(got, c.want) {
			t.Errorf("describe(%s) = %q, want %q", c.name, got, c.want)
		}
	}
	if describe(protocol.FilesKindDir, "", "x", nil) != "folder" {
		t.Error("a folder isn't described as one")
	}
}

func TestContentTypeTreatsSVGAsImage(t *testing.T) {
	svg := []byte(`<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>`)
	if got := contentType("logo.svg", svg); got != "image/svg+xml" {
		t.Errorf("contentType(svg) = %q", got)
	}
	if got := contentType("page.html", []byte("<html><svg></svg></html>")); got == "image/svg+xml" {
		t.Error("an HTML page was taken for an SVG")
	}
}

func TestPanelMarker(t *testing.T) {
	head := []byte("# Managed by Panel — id: site:example.com\nserver {}\n")
	if got := panelMarker(head); got != "site:example.com" {
		t.Errorf("panelMarker = %q", got)
	}
	if panelMarker([]byte("server {}\n")) != "" {
		t.Error("a marker found in a plain file")
	}
}

func TestSplitCompletion(t *testing.T) {
	cases := map[string][2]string{
		"/etc/ngi": {"/etc", "ngi"},
		"/etc/":    {"/etc", ""},
		"/e":       {"/", "e"},
		"/":        {"/", ""},
	}
	for in, want := range cases {
		dir, prefix := splitCompletion(in)
		if dir != want[0] || prefix != want[1] {
			t.Errorf("splitCompletion(%q) = %q, %q; want %q, %q", in, dir, prefix, want[0], want[1])
		}
	}
}

func TestCommonPrefix(t *testing.T) {
	m := func(names ...string) []protocol.FilesCompleteResultMatchesElem {
		var out []protocol.FilesCompleteResultMatchesElem
		for _, n := range names {
			out = append(out, protocol.FilesCompleteResultMatchesElem{Name: n})
		}
		return out
	}
	if got := commonPrefix(m("nginx", "nginx-common", "nginx.conf")); got != "nginx" {
		t.Errorf("commonPrefix = %q", got)
	}
	if got := commonPrefix(m("café-a", "café-b")); got != "café-" {
		t.Errorf("commonPrefix(utf8) = %q", got)
	}
	if commonPrefix(nil) != "" {
		t.Error("commonPrefix(nil) not empty")
	}
}

func TestMatcher(t *testing.T) {
	glob := matcher("*.CONF")
	if !glob("nginx.conf") || glob("nginx.conf.bak") {
		t.Error("glob match is wrong")
	}
	plain := matcher("Nginx")
	if !plain("sites-nginx-old") || plain("apache") {
		t.Error("contains match is wrong")
	}
}

func TestParsePasswdAndGroup(t *testing.T) {
	users := parsePasswd(strings.NewReader("root:x:0:0:root:/root:/bin/bash\n#comment\nbad line\nalice:x:1000:1000::/home/alice:/bin/bash\n"))
	want := []protocol.FilesAccount{{Name: "alice", Uid: 1000, Home: "/home/alice"}, {Name: "root", Uid: 0, Home: "/root"}}
	if !reflect.DeepEqual(users, want) {
		t.Errorf("parsePasswd = %+v", users)
	}
	groups := parseGroup(strings.NewReader("root:x:0:\nwww-data:x:33:alice\nbroken\n"))
	if len(groups) != 2 || groups[1].Name != "www-data" || groups[1].Gid != 33 {
		t.Errorf("parseGroup = %+v", groups)
	}
}

func TestCleanEntryNameStopsZipSlip(t *testing.T) {
	bad := []string{"", "/etc/passwd", "../x", "a/../../x", "a/..", "..", "a\x00b", `..\x`, "."}
	for _, n := range bad {
		if _, ok := cleanEntryName(n); ok {
			t.Errorf("cleanEntryName(%q) accepted", n)
		}
	}
	good := map[string]string{"a/b.txt": "a/b.txt", "./a//b": "a/b", "dir/": "dir", `win\path.txt`: "win/path.txt"}
	for in, want := range good {
		if got, ok := cleanEntryName(in); !ok || got != want {
			t.Errorf("cleanEntryName(%q) = %q, %v; want %q", in, got, ok, want)
		}
	}
}

func TestSafeLinkTarget(t *testing.T) {
	if !safeLinkTarget("a/b/link", "../c") || !safeLinkTarget("link", "c/d") {
		t.Error("a link inside the folder was refused")
	}
	for _, target := range []string{"/etc/passwd", "../../x", "", "../.."} {
		if safeLinkTarget("a/link", target) {
			t.Errorf("safeLinkTarget(a/link, %q) accepted", target)
		}
	}
}

func TestArchiveFormat(t *testing.T) {
	cases := map[string]string{"a.tar.gz": "tar.gz", "A.TGZ": "tar.gz", "b.tar": "tar", "c.zip": "zip", "d.rar": "", "e.gz": ""}
	for name, want := range cases {
		if got := archiveFormat(name); got != want {
			t.Errorf("archiveFormat(%q) = %q, want %q", name, got, want)
		}
	}
}

func TestCleanStagingRemovesOnlyOldUnusedFiles(t *testing.T) {
	dir := t.TempDir()
	now := time.Now()
	write := func(name string, age time.Duration) {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(p, now.Add(-age), now.Add(-age)); err != nil {
			t.Fatal(err)
		}
	}
	write("old", 2*time.Hour)
	write("old-in-use", 2*time.Hour)
	write("new", time.Minute)
	removed := cleanStaging(dir, now, map[string]bool{"old-in-use": true})
	if !reflect.DeepEqual(removed, []string{"old"}) {
		t.Fatalf("removed = %v", removed)
	}
	for _, name := range []string{"old-in-use", "new"} {
		if _, err := os.Stat(filepath.Join(dir, name)); err != nil {
			t.Errorf("%s was removed", name)
		}
	}
}

func TestJobsLimitAndRecoverFromPanic(t *testing.T) {
	var r jobRegistry
	block := make(chan struct{})
	for i := 0; i < maxJobsPerUser; i++ {
		if _, err := r.start("alice", protocol.FilesJobResultKindSizes, time.Minute, func(ctx context.Context, j *fileJob) (string, error) {
			<-block
			return "", nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := r.start("alice", protocol.FilesJobResultKindSizes, time.Minute, nil); !isCode(err, protocol.RpcErrorCodeConflict) {
		t.Fatalf("fifth job: err = %v, want conflict", err)
	}
	close(block)

	j, err := r.start("bob", protocol.FilesJobResultKindCopy, time.Minute, func(context.Context, *fileJob) (string, error) {
		panic("boom")
	})
	if err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for j.result().State == protocol.FilesJobResultStateRunning && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if res := j.result(); res.State != protocol.FilesJobResultStateFailed || !strings.Contains(res.Error, "boom") {
		t.Fatalf("panicking job = %+v", res)
	}
	if _, err := r.get("alice", j.id); err == nil {
		t.Fatal("another account read bob's job")
	}
}

func TestIDIntRefusesWhatWouldWrap(t *testing.T) {
	if v, ok := idInt(1000); !ok || v != 1000 {
		t.Fatalf("idInt(1000) = %d, %v", v, ok)
	}
	if _, ok := idInt(1 << 31); ok {
		t.Fatal("an id past MaxInt32 was converted")
	}
}
