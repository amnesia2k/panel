package dockerapi

import (
	"context"
	"errors"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

// fakeDaemon serves handler on a Unix socket, like dockerd.
func fakeDaemon(t *testing.T, handler http.HandlerFunc) *Client {
	t.Helper()
	dir, err := os.MkdirTemp("", "dk")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	sock := filepath.Join(dir, "d.sock")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Skipf("no unix sockets here: %v", err)
	}
	srv := &http.Server{Handler: handler}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close() })
	return New(sock)
}

func frame(kind byte, text string) []byte {
	n := len(text)
	return append([]byte{kind, 0, 0, 0, byte(n >> 24), byte(n >> 16), byte(n >> 8), byte(n)}, text...)
}

func TestDemux(t *testing.T) {
	raw := append(frame(1, "out line\n"), frame(2, "err line\n")...)
	if got := Demux(raw); got != "out line\nerr line\n" {
		t.Fatalf("Demux = %q", got)
	}
	if got := Demux([]byte("plain text from a tty\n")); got != "plain text from a tty\n" {
		t.Fatalf("plain = %q", got)
	}
}

func TestClientCalls(t *testing.T) {
	var asked []string
	c := fakeDaemon(t, func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, r.Method+" "+r.URL.Path+"?"+r.URL.RawQuery)
		switch r.URL.Path {
		case "/containers/json":
			_, _ = w.Write([]byte(`[{"Id":"abc","Names":["/api"],"State":"running","Labels":{"com.docker.compose.project":"shop"}}]`))
		case "/containers/abc/json":
			_, _ = w.Write([]byte(`{"Config":{"Tty":false}}`))
		case "/containers/abc/logs":
			_, _ = w.Write(frame(1, "hello\n"))
		case "/containers/abc/stop":
			w.WriteHeader(http.StatusNotModified)
		case "/images/sha256:dead":
			w.WriteHeader(http.StatusConflict)
			_, _ = w.Write([]byte(`{"message":"image is being used by running container abc"}`))
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"message":"No such container"}`))
		}
	})
	ctx := context.Background()
	list, err := c.Containers(ctx)
	if err != nil || len(list) != 1 || list[0].Names[0] != "/api" || list[0].Labels["com.docker.compose.project"] != "shop" {
		t.Fatalf("Containers = %+v, %v", list, err)
	}
	if text, err := c.Logs(ctx, "abc", 50); err != nil || text != "hello\n" {
		t.Fatalf("Logs = %q, %v", text, err)
	}
	if err := c.Stop(ctx, "abc"); err != nil {
		t.Fatalf("Stop of a stopped container should be fine: %v", err)
	}
	var apiErr *APIError
	if err := c.RemoveImage(ctx, "sha256:dead"); !errors.As(err, &apiErr) || apiErr.Status != 409 || apiErr.Message != "image is being used by running container abc" {
		t.Fatalf("RemoveImage = %v", err)
	}
	if err := c.Start(ctx, "nope"); !errors.As(err, &apiErr) || apiErr.Status != 404 {
		t.Fatalf("Start = %v", err)
	}
	want := map[string]bool{"GET /containers/json?all=1": true, "GET /containers/abc/logs?stderr=1&stdout=1&tail=50&timestamps=1": true, "POST /containers/abc/stop?t=10": true}
	for _, a := range asked {
		delete(want, a)
	}
	if len(want) != 0 {
		t.Errorf("never asked %v (asked %v)", want, asked)
	}
}

func TestUnavailable(t *testing.T) {
	c := New(filepath.Join(t.TempDir(), "missing.sock"))
	if _, err := c.Version(context.Background()); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("err = %v", err)
	}
}

func TestMemoryUsed(t *testing.T) {
	var s Stats
	s.Memory.Usage = 100
	s.Memory.Stats = map[string]uint64{"inactive_file": 30}
	if s.MemoryUsed() != 70 {
		t.Fatalf("v2 = %d", s.MemoryUsed())
	}
	s.Memory.Stats = map[string]uint64{"total_inactive_file": 40, "inactive_file": 1}
	if s.MemoryUsed() != 60 {
		t.Fatalf("v1 = %d", s.MemoryUsed())
	}
}
