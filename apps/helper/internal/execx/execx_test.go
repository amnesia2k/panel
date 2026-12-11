package execx

import (
	"context"
	"errors"
	"testing"
)

func TestRejectsRelativePath(t *testing.T) {
	_, err := Run(context.Background(), Cmd{Path: "sh", Args: []string{"-c", "id"}})
	if !errors.Is(err, ErrNotAbsolute) {
		t.Fatalf("want ErrNotAbsolute, got %v", err)
	}
}

func TestCappedWriter(t *testing.T) {
	w := &capped{max: 4}
	n, _ := w.Write([]byte("abcdef"))
	if n != 6 || w.buf.String() != "abcd" || !w.truncated {
		t.Fatalf("n=%d buf=%q truncated=%v", n, w.buf.String(), w.truncated)
	}
}
