package audit

import (
	"context"
	"strings"
	"testing"

	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

func TestRecordTakesTheUserFromTheTicket(t *testing.T) {
	var got []Event
	r := &Recorder{Record: func(e Event) { got = append(got, e) }}
	rows := 3
	_, err := r.record(context.Background(), rpc.Caller{User: "alice", Role: protocol.RoleAdmin}, protocol.AuditRecordParams{
		Action: "databases.change", Target: "prod › public.users", Detail: "UPDATE users SET name = ?\nWHERE id = ?", Rows: &rows,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].User != "alice" || got[0].Action != "databases.change" || !got[0].OK {
		t.Fatalf("got %+v", got)
	}
	want := "prod › public.users: UPDATE users SET name = ? WHERE id = ? (3 rows)"
	if got[0].Detail != want {
		t.Fatalf("detail %q, want %q", got[0].Detail, want)
	}
}

func TestRecordRefusesOtherActionsAndCaps(t *testing.T) {
	var got []Event
	r := &Recorder{Record: func(e Event) { got = append(got, e) }}
	for _, action := range []string{"login", "recipe.apply", "databases.", "databases.x y"} {
		if _, err := r.record(context.Background(), rpc.Caller{User: "a"}, protocol.AuditRecordParams{Action: action, Target: "t"}); err == nil {
			t.Fatalf("%q accepted", action)
		}
	}
	if _, err := r.record(context.Background(), rpc.Caller{User: "a"}, protocol.AuditRecordParams{Action: "databases.query", Target: " "}); err == nil {
		t.Fatal("empty target accepted")
	}
	_, err := r.record(context.Background(), rpc.Caller{User: "a"}, protocol.AuditRecordParams{
		Action: "databases.query", Target: "t", Detail: strings.Repeat("é", 5000),
	})
	if err != nil || len(got) != 1 || len(got[0].Detail) > maxRecordTarget+maxRecordDetail+20 {
		t.Fatalf("err %v, %d events, detail %d bytes", err, len(got), len(got[0].Detail))
	}
}
