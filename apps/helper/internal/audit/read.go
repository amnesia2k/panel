package audit

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"strings"

	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

const (
	// maxReadBytes is how much of the log's newest end one listing reads.
	// About 40,000 events: months on a busy panel, and a few hundred
	// milliseconds to parse. Older events stay in the file.
	maxReadBytes = 8 << 20
	defaultLimit = 50
	maxLimit     = 200
)

// Viewer serves audit.list from the audit file.
type Viewer struct {
	Path string
}

// Register adds audit.list.
func (v *Viewer) Register(srv *rpc.Server) {
	rpc.Register(srv, protocol.MethodAuditList, v.list)
}

func (v *Viewer) list(_ context.Context, _ rpc.Caller, p protocol.AuditListParams) (protocol.AuditListResult, error) {
	data, truncated, err := readTail(v.Path, maxReadBytes)
	if err != nil {
		return protocol.AuditListResult{}, err
	}
	return Filter(data, truncated, p), nil
}

// readTail returns the last max bytes of path, starting at a line boundary.
func readTail(path string, max int64) ([]byte, bool, error) {
	// #nosec G304 -- the helper's own audit file, from its flags.
	f, err := os.Open(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, false, err
	}
	start := int64(0)
	if info.Size() > max {
		start = info.Size() - max
	}
	if _, err := f.Seek(start, io.SeekStart); err != nil {
		return nil, false, err
	}
	data, err := io.ReadAll(io.LimitReader(f, max))
	if err != nil {
		return nil, false, err
	}
	if start > 0 {
		// Drop the partial first line.
		if i := bytes.IndexByte(data, '\n'); i >= 0 {
			data = data[i+1:]
		}
	}
	return data, start > 0, nil
}

// Filter parses JSON lines and returns one page, newest first. Lines that
// don't parse (a crash mid-write) are skipped rather than failing the page.
func Filter(data []byte, truncated bool, p protocol.AuditListParams) protocol.AuditListResult {
	limit := defaultLimit
	if p.Limit != nil && *p.Limit >= 1 && *p.Limit <= maxLimit {
		limit = *p.Limit
	}
	offset := 0
	if p.Offset != nil && *p.Offset > 0 {
		offset = *p.Offset
	}
	lines := bytes.Split(data, []byte{'\n'})
	events := []protocol.AuditEvent{}
	total := 0
	for i := len(lines) - 1; i >= 0; i-- {
		line := bytes.TrimSpace(lines[i])
		if len(line) == 0 {
			continue
		}
		var e Event
		if err := json.Unmarshal(line, &e); err != nil || e.Action == "" {
			continue
		}
		if !matches(e, p) {
			continue
		}
		total++
		if total <= offset || len(events) >= limit {
			continue
		}
		events = append(events, toProtocol(e))
	}
	return protocol.AuditListResult{Events: events, Total: total, Truncated: truncated}
}

func matches(e Event, p protocol.AuditListParams) bool {
	if p.Action != nil && *p.Action != "" && !strings.HasPrefix(e.Action, *p.Action) {
		return false
	}
	if p.User != nil && *p.User != "" && e.User != *p.User {
		return false
	}
	if p.Ok != nil && e.OK != *p.Ok {
		return false
	}
	return true
}

func toProtocol(e Event) protocol.AuditEvent {
	out := protocol.AuditEvent{Time: e.Time.UTC(), Action: e.Action, Ok: e.OK}
	if e.User != "" {
		out.User = &e.User
	}
	if e.RemoteIP != "" {
		out.RemoteIp = &e.RemoteIP
	}
	if e.Detail != "" {
		out.Detail = &e.Detail
	}
	return out
}
