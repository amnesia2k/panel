package audit

import (
	"context"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"

	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// recordAction is the only kind of action the API may write: database
// changes, which happen in the API (it holds the drivers). Everything
// else is recorded by the helper where it happens, so the API can't add
// a false "login" or "recipe.apply" line.
var recordAction = regexp.MustCompile(`^databases\.[a-zA-Z.]{1,60}$`)

const (
	maxRecordTarget = 512
	maxRecordDetail = 4096
)

// Recorder serves audit.record.
type Recorder struct {
	Record func(Event)
}

// Register adds audit.record.
func (r *Recorder) Register(srv *rpc.Server) {
	rpc.Register(srv, protocol.MethodAuditRecord, r.record)
}

// record writes one event for the API. Who did it comes from the
// caller's ticket, never from the parameters: a compromised API can
// write a line, but not in someone else's name.
func (r *Recorder) record(_ context.Context, c rpc.Caller, p protocol.AuditRecordParams) (rpc.Empty, error) {
	if !recordAction.MatchString(p.Action) {
		return rpc.Empty{}, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "Only database actions can be recorded this way.")
	}
	target := clean(p.Target, maxRecordTarget)
	detail := clean(p.Detail, maxRecordDetail)
	if target == "" {
		return rpc.Empty{}, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "Say what the action was on.")
	}
	line := target
	if detail != "" {
		line += ": " + detail
	}
	if p.Rows != nil {
		line += fmt.Sprintf(" (%d rows)", *p.Rows)
	}
	r.Record(Event{Action: p.Action, User: c.User, OK: true, Detail: line})
	return rpc.Empty{}, nil
}

// clean keeps one line of valid text: newlines would let a statement
// fake extra entries in a plain-text reading of the log.
func clean(s string, max int) string {
	s = strings.ToValidUTF8(s, "?")
	s = strings.Map(func(r rune) rune {
		if r == '\n' || r == '\r' || r == '\t' {
			return ' '
		}
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, s)
	s = strings.TrimSpace(s)
	for len(s) > max {
		_, size := utf8.DecodeLastRuneInString(s)
		s = s[:len(s)-size]
	}
	return s
}
