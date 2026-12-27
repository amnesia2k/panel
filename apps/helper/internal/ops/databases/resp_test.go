package databases

import (
	"bufio"
	"context"
	"net"
	"strings"
	"testing"
)

func TestSplitRedisArgs(t *testing.T) {
	got, err := splitRedisArgs(`AUTH "ad min" "p\"w\\d"`)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"AUTH", "ad min", `p"w\d`}
	if strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("got %q, want %q", got, want)
	}
	if _, err := splitRedisArgs(`AUTH "open`); err == nil {
		t.Fatal("unbalanced quotes must fail")
	}
}

// fakeRedis answers each command with the next canned reply.
func fakeRedis(t *testing.T, replies ...string) (int, chan []string) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	seen := make(chan []string, len(replies))
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer func() { _ = conn.Close() }()
		r := bufio.NewReader(conn)
		for _, reply := range replies {
			var out strings.Builder
			if err := readRESP(r, &out); err != nil {
				return
			}
			seen <- strings.Split(strings.TrimSuffix(out.String(), "\n"), "\n")
			_, _ = conn.Write([]byte(reply))
		}
	}()
	return ln.Addr().(*net.TCPAddr).Port, seen
}

func TestRespRunPrintsRepliesLikeRedisCli(t *testing.T) {
	port, seen := fakeRedis(t,
		"*2\r\n$7\r\naclfile\r\n$0\r\n\r\n",
		"+OK\r\n",
		"-ERR The server is running without a config file\r\n",
		":1\r\n",
	)
	out, err := respRun(context.Background(), port, "CONFIG GET aclfile\nACL SETUSER panel_ro reset on >pw ~* +@read\nCONFIG REWRITE\nACL DELUSER panel_ro\n")
	if err != nil {
		t.Fatal(err)
	}
	want := "aclfile\n\nOK\nERR The server is running without a config file\n1\n"
	if out != want {
		t.Fatalf("got %q, want %q", out, want)
	}
	if first := <-seen; strings.Join(first, " ") != "CONFIG GET aclfile" {
		t.Fatalf("sent %q", first)
	}
}

func TestRespRunFailsWhenNothingListens(t *testing.T) {
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()
	if _, err := respRun(context.Background(), port, "PING\n"); err == nil {
		t.Fatal("expected a connection error")
	}
}
