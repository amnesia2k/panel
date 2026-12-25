package audit

import (
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"testing"
	"time"

	"panel/helper/internal/protocol"
)

func TestFilterNewestFirstWithPaging(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "audit.log")
	l, err := Open(path, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	base := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	for i, e := range []Event{
		{Action: "login", User: "alice", OK: true},
		{Action: "login", User: "bob", OK: false, Detail: "bad credentials"},
		{Action: "recipe.apply", User: "alice", OK: true},
		{Action: "login", User: "alice", OK: true},
	} {
		e.Time = base.Add(time.Duration(i) * time.Minute)
		l.Record(e)
	}
	_ = l.Close()
	// A torn last line from a crash is skipped.
	f, _ := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0o600)
	_, _ = f.WriteString(`{"time":"2026-12-01T00:09:00Z","act`)
	_ = f.Close()

	data, truncated, err := readTail(path, maxReadBytes)
	if err != nil || truncated {
		t.Fatal(err, truncated)
	}
	all := Filter(data, false, protocol.AuditListParams{})
	if all.Total != 4 || all.Events[0].Action != "login" || !all.Events[0].Time.Equal(base.Add(3*time.Minute)) {
		t.Fatalf("all = %+v", all)
	}
	login, alice, one, off := "login", "alice", 1, 1
	page := Filter(data, false, protocol.AuditListParams{Action: &login, User: &alice, Limit: &one, Offset: &off})
	if page.Total != 2 || len(page.Events) != 1 || !page.Events[0].Time.Equal(base) {
		t.Fatalf("page = %+v", page)
	}
	failed := false
	if got := Filter(data, false, protocol.AuditListParams{Ok: &failed}); got.Total != 1 || *got.Events[0].Detail != "bad credentials" {
		t.Fatalf("failed = %+v", got)
	}

	// Reading only the tail starts at a whole line and says so.
	tail, truncated, err := readTail(path, 120)
	if err != nil || !truncated {
		t.Fatal(err, truncated)
	}
	if got := Filter(tail, truncated, protocol.AuditListParams{}); !got.Truncated || got.Total >= 4 {
		t.Fatalf("tail = %+v", got)
	}
}

func TestMissingFileIsEmpty(t *testing.T) {
	data, _, err := readTail(filepath.Join(t.TempDir(), "none.log"), maxReadBytes)
	if err != nil || len(Filter(data, false, protocol.AuditListParams{}).Events) != 0 {
		t.Fatal(err)
	}
}
