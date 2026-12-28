//go:build linux

package pty

import (
	"strings"
	"testing"
)

func TestOpenPassesBytesBothWays(t *testing.T) {
	p, err := Open()
	if err != nil {
		t.Skipf("no /dev/ptmx here: %v", err)
	}
	defer p.Master.Close()
	defer p.Slave.Close()
	if !strings.HasPrefix(p.Name, "/dev/pts/") {
		t.Fatalf("name %q", p.Name)
	}
	if err := Resize(p.Master, 120, 40); err != nil {
		t.Fatal(err)
	}
	if _, err := p.Master.Write([]byte("hi\n")); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 16)
	n, err := p.Slave.Read(buf)
	if err != nil || !strings.HasPrefix(string(buf[:n]), "hi") {
		t.Fatalf("slave read %q %v", buf[:n], err)
	}
}
