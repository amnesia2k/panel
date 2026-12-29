package explorer

import (
	"archive/zip"
	"context"
	"encoding/base64"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"panel/helper/internal/audit"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// These run as whoever runs go test. The fake account has uid 0, so the
// explorer acts with the test process's own rights (beneath.As does
// nothing for root): enough to test the rules and the file handling. The
// account switching itself is tested in root_linux_test.go, as root.

func newTestService(t *testing.T) (*Service, rpc.Caller, string) {
	t.Helper()
	tree := t.TempDir()
	s := &Service{
		StateDir: t.TempDir(),
		Lookup:   fakeAccounts(Account{Name: "tester", UID: 0, GID: 0, Home: tree}),
	}
	c := rpc.Caller{User: "tester", Role: protocol.RoleAdmin, Ticket: "t", LastAuthAt: time.Now()}
	return s, c, tree
}

func write(t *testing.T, p, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func waitJob(t *testing.T, s *Service, c rpc.Caller, id string) protocol.FilesJobResult {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		res, err := s.Job(context.Background(), c, protocol.FilesJobParams{JobID: id})
		if err != nil {
			t.Fatal(err)
		}
		if res.State != protocol.FilesJobResultStateRunning || time.Now().After(deadline) {
			return res
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestLsShowsWhatLsShows(t *testing.T) {
	s, c, tree := newTestService(t)
	write(t, tree+"/b.txt", "hello")
	write(t, tree+"/.hidden", "x")
	if err := os.Mkdir(tree+"/sub", 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("b.txt", tree+"/link"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("nowhere", tree+"/broken"); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Mkfifo(tree+"/pipe", 0o600); err != nil {
		t.Fatal(err)
	}
	out, err := s.Ls(context.Background(), c, protocol.FilesLsParams{Path: tree, Limit: 100})
	if err != nil {
		t.Fatal(err)
	}
	if out.Total != 6 || len(out.Entries) != 6 {
		t.Fatalf("total %d, entries %+v", out.Total, out.Entries)
	}
	if out.Entries[0].Name != "sub" || out.Entries[0].Kind != protocol.FilesKindDir || out.Entries[0].Perm != 0o750 {
		t.Errorf("folders first: got %+v", out.Entries[0])
	}
	byName := map[string]protocol.FilesLsEntry{}
	for _, e := range out.Entries {
		byName[e.Name] = e
	}
	if l := byName["link"]; l.Kind != protocol.FilesKindLink || l.Target != "b.txt" || l.Broken {
		t.Errorf("link = %+v", l)
	}
	if b := byName["broken"]; !b.Broken {
		t.Errorf("broken link = %+v", b)
	}
	if p := byName["pipe"]; p.Kind != protocol.FilesKindOther {
		t.Errorf("fifo = %+v", p)
	}
	if f := byName["b.txt"]; f.Size != 5 || f.Kind != protocol.FilesKindFile {
		t.Errorf("file = %+v", f)
	}

	page, err := s.Ls(context.Background(), c, protocol.FilesLsParams{Path: tree, Offset: 4, Limit: 100})
	if err != nil || len(page.Entries) != 2 {
		t.Fatalf("second page = %+v, %v", page.Entries, err)
	}
}

func TestDevicesAndFIFOsAreNeverOpened(t *testing.T) {
	s, c, tree := newTestService(t)
	if err := syscall.Mkfifo(tree+"/pipe", 0o600); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	// Opening a FIFO for reading blocks until a writer comes: if Cat
	// opened it, this would hang.
	go func() {
		_, err := s.Cat(context.Background(), c, protocol.FilesPathParams{Path: tree + "/pipe"})
		done <- err
	}()
	select {
	case err := <-done:
		if !isCode(err, protocol.RpcErrorCodeBadRequest) {
			t.Fatalf("cat fifo: err = %v, want bad_request", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Cat opened a FIFO")
	}
	if _, err := s.Cat(context.Background(), c, protocol.FilesPathParams{Path: "/dev/zero"}); err == nil {
		t.Fatal("Cat read a device")
	}
}

func TestMagicLinksAreNotFollowed(t *testing.T) {
	s, c, tree := newTestService(t)
	write(t, tree+"/secret.txt", "data")
	f, err := os.Open(tree + "/secret.txt")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	p := "/proc/self/fd/" + strconv.Itoa(int(f.Fd()))
	if _, err := s.Cat(context.Background(), c, protocol.FilesPathParams{Path: p}); err == nil {
		t.Fatalf("Cat followed the magic link %s", p)
	}
}

func TestCatTextImageAndBinary(t *testing.T) {
	s, c, tree := newTestService(t)
	write(t, tree+"/a.txt", "hello\n")
	write(t, tree+"/b.bin", "a\x00b")
	write(t, tree+"/logo.svg", `<svg xmlns="http://www.w3.org/2000/svg"></svg>`)
	txt, err := s.Cat(context.Background(), c, protocol.FilesPathParams{Path: tree + "/a.txt"})
	if err != nil || txt.Content != "hello\n" || txt.Binary || txt.Sha256 == nil || *txt.Sha256 != digest([]byte("hello\n")) {
		t.Fatalf("text = %+v, %v", txt, err)
	}
	bin, err := s.Cat(context.Background(), c, protocol.FilesPathParams{Path: tree + "/b.bin"})
	if err != nil || !bin.Binary || bin.Content != "" {
		t.Fatalf("binary = %+v, %v", bin, err)
	}
	svg, err := s.Cat(context.Background(), c, protocol.FilesPathParams{Path: tree + "/logo.svg"})
	if err != nil || svg.Mime != "image/svg+xml" || svg.Image == "" {
		t.Fatalf("svg = %+v, %v", svg, err)
	}
}

func TestSecretsNeedThePasswordAndAreAudited(t *testing.T) {
	s, c, tree := newTestService(t)
	var actions []string
	s.Audit = func(e audit.Event) { actions = append(actions, e.Action) }
	write(t, tree+"/app/.env", "TOKEN=1")
	stale := c
	stale.LastAuthAt = time.Now().Add(-time.Hour)
	if _, err := s.Cat(context.Background(), stale, protocol.FilesPathParams{Path: tree + "/app/.env"}); !isCode(err, protocol.RpcErrorCodeReauthRequired) {
		t.Fatalf("stale password: err = %v", err)
	}
	if out, err := s.Cat(context.Background(), c, protocol.FilesPathParams{Path: tree + "/app/.env"}); err != nil || out.Content != "TOKEN=1" {
		t.Fatalf("fresh password: %+v, %v", out, err)
	}
	if !strings.Contains(strings.Join(actions, ","), "files.secretRead") {
		t.Fatalf("secret read not audited: %v", actions)
	}
}

func TestLockedPathsRefusedEvenAsRoot(t *testing.T) {
	s, c, _ := newTestService(t)
	write(t, s.StateDir+"/totp/tester", "SECRET")
	if _, err := s.Ls(context.Background(), c, protocol.FilesLsParams{Path: s.StateDir + "/totp", Limit: 10}); !isCode(err, protocol.RpcErrorCodeForbidden) {
		t.Fatalf("ls totp: err = %v", err)
	}
	if _, err := s.Cat(context.Background(), c, protocol.FilesPathParams{Path: s.StateDir + "/totp/tester"}); !isCode(err, protocol.RpcErrorCodeForbidden) {
		t.Fatalf("cat totp: err = %v", err)
	}
	// Through a link, too: the rule is on where the path really leads.
	link := filepath.Join(t.TempDir(), "sneaky")
	if err := os.Symlink(s.StateDir+"/totp", link); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Ls(context.Background(), c, protocol.FilesLsParams{Path: link, Limit: 10}); !isCode(err, protocol.RpcErrorCodeForbidden) {
		t.Fatalf("ls through a link: err = %v", err)
	}
}

func TestSaveChecksTheVersionAndKeepsABackup(t *testing.T) {
	s, c, tree := newTestService(t)
	p := tree + "/conf.txt"
	created, err := s.Save(context.Background(), c, protocol.FilesSaveParams{Path: p, Content: "one", BaseSha256: missing})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Save(context.Background(), c, protocol.FilesSaveParams{Path: p, Content: "two", BaseSha256: missing}); !isCode(err, protocol.RpcErrorCodeConflict) {
		t.Fatalf("stale save: err = %v, want conflict", err)
	}
	saved, err := s.Save(context.Background(), c, protocol.FilesSaveParams{Path: p, Content: "two", BaseSha256: created.Sha256})
	if err != nil {
		t.Fatal(err)
	}
	if got, _ := os.ReadFile(p); string(got) != "two" {
		t.Fatalf("file = %q", got)
	}
	if saved.Backup == "" {
		t.Fatal("no backup of the old version")
	}
	if old, err := os.ReadFile(saved.Backup); err != nil || string(old) != "one" {
		t.Fatalf("backup = %q, %v", old, err)
	}
}

func TestPanelOwnFilesAreNotWritten(t *testing.T) {
	s, c, _ := newTestService(t)
	if _, err := s.Save(context.Background(), c, protocol.FilesSaveParams{Path: s.StateDir + "/audit.log", Content: "x", BaseSha256: missing}); !isCode(err, protocol.RpcErrorCodeForbidden) {
		t.Fatalf("save into the state folder: err = %v", err)
	}
}

func TestRemoveKeepsABackupAndAsksForFolders(t *testing.T) {
	s, c, tree := newTestService(t)
	write(t, tree+"/old.txt", "keep me")
	out, err := s.Remove(context.Background(), c, protocol.FilesConfirmParams{Path: tree + "/old.txt"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(tree + "/old.txt"); !os.IsNotExist(err) {
		t.Fatal("file still there")
	}
	if got, err := os.ReadFile(out.Backup); err != nil || string(got) != "keep me" {
		t.Fatalf("backup = %q, %v", got, err)
	}

	write(t, tree+"/dir/a/b.txt", "x")
	if _, err := s.Remove(context.Background(), c, protocol.FilesConfirmParams{Path: tree + "/dir"}); !isCode(err, protocol.RpcErrorCodeBadRequest) {
		t.Fatalf("non-empty folder without its name: err = %v", err)
	}
	preview, err := s.Preview(context.Background(), c, protocol.FilesPathParams{Path: tree + "/dir"})
	if err != nil || preview.Files != 1 || preview.Folders != 1 {
		t.Fatalf("preview = %+v, %v", preview, err)
	}
	res, err := s.Remove(context.Background(), c, protocol.FilesConfirmParams{Path: tree + "/dir", Confirm: "dir"})
	if err != nil || res.JobID == "" {
		t.Fatalf("remove folder = %+v, %v", res, err)
	}
	if job := waitJob(t, s, c, res.JobID); job.State != protocol.FilesJobResultStateSucceeded {
		t.Fatalf("job = %+v", job)
	}
	if _, err := os.Stat(tree + "/dir"); !os.IsNotExist(err) {
		t.Fatal("folder still there")
	}
}

func TestUploadInChunks(t *testing.T) {
	s, c, tree := newTestService(t)
	data := strings.Repeat("panel", 1000)
	start, err := s.UploadStart(context.Background(), c, protocol.FilesUploadStartParams{Dir: tree, Name: "site/index.html", Size: len(data)})
	if err != nil {
		t.Fatal(err)
	}
	half := len(data) / 2
	for i, part := range []string{data[:half], data[half:]} {
		if _, err := s.UploadChunk(context.Background(), c, protocol.FilesUploadChunkParams{UploadID: start.UploadID, Index: i, Data: base64.StdEncoding.EncodeToString([]byte(part))}); err != nil {
			t.Fatal(err)
		}
	}
	job, err := s.UploadFinish(context.Background(), c, protocol.FilesUploadIDParams{UploadID: start.UploadID})
	if err != nil {
		t.Fatal(err)
	}
	if res := waitJob(t, s, c, job.JobID); res.State != protocol.FilesJobResultStateSucceeded {
		t.Fatalf("upload job = %+v", res)
	}
	if got, _ := os.ReadFile(tree + "/site/index.html"); string(got) != data {
		t.Fatalf("uploaded %d bytes, want %d", len(got), len(data))
	}
	if _, err := s.UploadStart(context.Background(), c, protocol.FilesUploadStartParams{Dir: tree, Name: "site/index.html", Size: 1}); !isCode(err, protocol.RpcErrorCodeConflict) {
		t.Fatalf("upload over a file without replace: err = %v", err)
	}
	if _, err := s.UploadStart(context.Background(), c, protocol.FilesUploadStartParams{Dir: tree, Name: "../escape", Size: 1}); !isCode(err, protocol.RpcErrorCodeBadRequest) {
		t.Fatalf("upload name with ..: err = %v", err)
	}
}

func TestExtractStopsZipSlip(t *testing.T) {
	s, c, tree := newTestService(t)
	archive := tree + "/evil.zip"
	f, err := os.Create(archive)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	for _, name := range []string{"ok.txt", "../escaped.txt"} {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = w.Write([]byte("x"))
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	_ = f.Close()
	if err := os.Mkdir(tree+"/out", 0o755); err != nil {
		t.Fatal(err)
	}
	job, err := s.Extract(context.Background(), c, protocol.FilesExtractParams{Path: archive, Dest: tree + "/out/inner"})
	if err != nil {
		t.Fatal(err)
	}
	if res := waitJob(t, s, c, job.JobID); res.State != protocol.FilesJobResultStateFailed || !strings.Contains(res.Error, "zip slip") {
		t.Fatalf("job = %+v, want a zip slip failure", res)
	}
	if _, err := os.Stat(tree + "/out/escaped.txt"); !os.IsNotExist(err) {
		t.Fatal("an entry landed outside the folder")
	}
}

func TestExtractStopsABomb(t *testing.T) {
	_, _, tree := newTestService(t)
	archive := tree + "/bomb.zip"
	f, err := os.Create(archive)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	w, err := zw.Create("zeros.bin")
	if err != nil {
		t.Fatal(err)
	}
	// 1 MiB of zeros packs to about a kilobyte: a small zip bomb.
	_, _ = w.Write(make([]byte, 1<<20))
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	_ = f.Close()
	// A budget far below what the archive unpacks to stands in for the
	// free-space and 20 GiB limits without filling a disk.
	const budget = 64 << 10
	_, err = extract(context.Background(), &fileJob{}, archive, tree+"/out", "zip", budget)
	if err == nil || !strings.Contains(err.Error(), "zip bomb") {
		t.Fatalf("err = %v, want the bomb refused", err)
	}
	if st, err := os.Stat(tree + "/out/zeros.bin"); err == nil && st.Size() > budget+1 {
		t.Fatalf("wrote %d bytes, past the budget", st.Size())
	}
}

func TestCompressThenExtract(t *testing.T) {
	s, c, tree := newTestService(t)
	write(t, tree+"/src/a.txt", "alpha")
	write(t, tree+"/src/deep/b.txt", "beta")
	for _, format := range []protocol.FilesCompressParamsFormat{protocol.FilesCompressParamsFormatTarGz, protocol.FilesCompressParamsFormatZip} {
		name := "pack." + string(format)
		job, err := s.Compress(context.Background(), c, protocol.FilesCompressParams{Dir: tree, Names: []string{"src"}, Name: name, Format: format})
		if err != nil {
			t.Fatal(err)
		}
		if res := waitJob(t, s, c, job.JobID); res.State != protocol.FilesJobResultStateSucceeded {
			t.Fatalf("%s compress = %+v", format, res)
		}
		dest := tree + "/out-" + string(format)
		job, err = s.Extract(context.Background(), c, protocol.FilesExtractParams{Path: tree + "/" + name, Dest: dest})
		if err != nil {
			t.Fatal(err)
		}
		if res := waitJob(t, s, c, job.JobID); res.State != protocol.FilesJobResultStateSucceeded {
			t.Fatalf("%s extract = %+v", format, res)
		}
		if got, _ := os.ReadFile(dest + "/src/deep/b.txt"); string(got) != "beta" {
			t.Fatalf("%s round trip: b.txt = %q", format, got)
		}
	}
}

func TestCompleteAndSearch(t *testing.T) {
	s, c, tree := newTestService(t)
	write(t, tree+"/nginx/nginx.conf", "x")
	write(t, tree+"/nginx-old/x", "x")
	write(t, tree+"/.nginxrc", "x")
	out, err := s.Complete(context.Background(), c, protocol.FilesPathParams{Path: tree + "/ngi"})
	if err != nil {
		t.Fatal(err)
	}
	if len(out.Matches) != 2 || out.Common != "nginx" {
		t.Fatalf("complete = %+v (dotfiles only when the prefix starts with .)", out)
	}
	found, err := s.Search(context.Background(), c, protocol.FilesSearchParams{Path: tree, Query: "*.conf"})
	if err != nil {
		t.Fatal(err)
	}
	if len(found.Results) != 1 || found.Results[0].Path != tree+"/nginx/nginx.conf" {
		t.Fatalf("search = %+v", found)
	}
}

func TestSizesJob(t *testing.T) {
	s, c, tree := newTestService(t)
	write(t, tree+"/big/a", strings.Repeat("x", 64<<10))
	write(t, tree+"/small/b", "x")
	job, err := s.Sizes(context.Background(), c, protocol.FilesPathParams{Path: tree})
	if err != nil {
		t.Fatal(err)
	}
	res := waitJob(t, s, c, job.JobID)
	if res.State != protocol.FilesJobResultStateSucceeded || len(res.Sizes) != 2 || res.Sizes[0].Name != "big" {
		t.Fatalf("sizes = %+v", res)
	}
}

func TestChmodAndStat(t *testing.T) {
	s, c, tree := newTestService(t)
	write(t, tree+"/run.sh", "#!/bin/sh\n")
	if _, err := s.Chmod(context.Background(), c, protocol.FilesChmodParams{Path: tree + "/run.sh", Perm: 0o750}); err != nil {
		t.Fatal(err)
	}
	st, err := s.Stat(context.Background(), c, protocol.FilesPathParams{Path: tree + "/run.sh"})
	if err != nil {
		t.Fatal(err)
	}
	if st.Perm != 0o750 || !strings.HasPrefix(st.Description, "script") {
		t.Fatalf("stat = %+v", st)
	}
}

func TestProcFilesAreReadDespiteSizeZero(t *testing.T) {
	s, c, _ := newTestService(t)
	out, err := s.Cat(context.Background(), c, protocol.FilesPathParams{Path: "/proc/self/status"})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.Content, "Name:") || out.Binary {
		t.Fatalf("/proc/self/status = %+v", out)
	}
}

func TestInsideRootRefusesEscapes(t *testing.T) {
	for _, bad := range []string{"../x", "a/../../x", "/etc/passwd", ".."} {
		if _, ok := insideRoot(bad); ok {
			t.Errorf("%q was let through", bad)
		}
	}
	for in, want := range map[string]string{"a/b.txt": "a/b.txt", "a/./b": "a/b", "a..b.txt": "a..b.txt"} {
		if got, ok := insideRoot(in); !ok || got != want {
			t.Errorf("insideRoot(%q) = %q, %v; want %q", in, got, ok, want)
		}
	}
}
