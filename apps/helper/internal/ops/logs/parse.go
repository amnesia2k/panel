package logs

import (
	"bufio"
	"bytes"
	"encoding/json"
	"strconv"
	"strings"
	"time"

	"panel/helper/internal/protocol"
)

// journalLine is the part of journalctl's JSON the panel shows. MESSAGE is
// a string, or an array of bytes when it isn't valid UTF-8.
type journalLine struct {
	Realtime   string          `json:"__REALTIME_TIMESTAMP"`
	Cursor     string          `json:"__CURSOR"`
	Unit       string          `json:"_SYSTEMD_UNIT"`
	Identifier string          `json:"SYSLOG_IDENTIFIER"`
	Comm       string          `json:"_COMM"`
	Priority   string          `json:"PRIORITY"`
	Message    json.RawMessage `json:"MESSAGE"`
}

// defaultPriority is "info", for lines that don't say.
const defaultPriority = 6

// ParseJournal reads `journalctl --output=json`, one object a line, and
// returns the entries and the last one's cursor.
func ParseJournal(raw []byte) ([]protocol.JournalEntry, string) {
	entries := []protocol.JournalEntry{}
	cursor := ""
	sc := bufio.NewScanner(bytes.NewReader(raw))
	sc.Buffer(make([]byte, 64<<10), 8<<20)
	for sc.Scan() {
		var l journalLine
		if json.Unmarshal(sc.Bytes(), &l) != nil {
			continue
		}
		cursor = l.Cursor
		unit := l.Unit
		if unit == "" {
			unit = l.Identifier
		}
		if unit == "" {
			unit = l.Comm
		}
		priority, err := strconv.Atoi(l.Priority)
		if err != nil {
			priority = defaultPriority
		}
		entries = append(entries, protocol.JournalEntry{Time: journalTime(l.Realtime), Unit: unit, Priority: priority, Message: message(l.Message)})
	}
	return entries, cursor
}

func journalTime(micros string) string {
	n, err := strconv.ParseInt(micros, 10, 64)
	if err != nil {
		return ""
	}
	return time.UnixMicro(n).UTC().Format(time.RFC3339Nano)
}

func message(raw json.RawMessage) string {
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s
	}
	var b []byte
	var ints []int
	if json.Unmarshal(raw, &ints) == nil {
		for _, i := range ints {
			b = append(b, byte(i))
		}
		return strings.ToValidUTF8(string(b), "?")
	}
	return ""
}

// ParseTimers reads `systemctl list-timers --all --output=json`, where
// next and last are microseconds since the epoch (0 or null for never).
func ParseTimers(raw []byte) []protocol.SystemTimer {
	var rows []struct {
		Unit      string `json:"unit"`
		Activates string `json:"activates"`
		Next      *int64 `json:"next"`
		Last      *int64 `json:"last"`
	}
	out := []protocol.SystemTimer{}
	if json.Unmarshal(bytes.TrimSpace(raw), &rows) != nil {
		return out
	}
	for _, r := range rows {
		t := protocol.SystemTimer{Unit: r.Unit, Activates: r.Activates}
		if r.Next != nil && *r.Next > 0 {
			v := time.UnixMicro(*r.Next).UTC().Format(time.RFC3339)
			t.Next = &v
		}
		if r.Last != nil && *r.Last > 0 {
			v := time.UnixMicro(*r.Last).UTC().Format(time.RFC3339)
			t.Last = &v
		}
		out = append(out, t)
	}
	return out
}

// ParseCrontab reads one crontab. System crontabs (/etc/crontab,
// /etc/cron.d) have a user field; a user's own crontab doesn't, so user
// is given. Comments and VAR=value lines are skipped.
func ParseCrontab(source string, content []byte, user string) []protocol.CronJob {
	var jobs []protocol.CronJob
	sc := bufio.NewScanner(bytes.NewReader(content))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") || isAssignment(line) {
			continue
		}
		fields := strings.Fields(line)
		timeFields := 5
		if strings.HasPrefix(fields[0], "@") {
			timeFields = 1
		}
		need := timeFields + 1
		if user == "" {
			need++
		}
		if len(fields) < need {
			continue
		}
		job := protocol.CronJob{Source: source, Schedule: strings.Join(fields[:timeFields], " "), User: user}
		rest := fields[timeFields:]
		if user == "" {
			job.User, rest = rest[0], rest[1:]
		}
		job.Command = strings.Join(rest, " ")
		jobs = append(jobs, job)
	}
	return jobs
}

// isAssignment spots SHELL=/bin/sh and MAILTO="" lines.
func isAssignment(line string) bool {
	name, _, ok := strings.Cut(line, "=")
	return ok && !strings.ContainsAny(name, " \t*/@")
}
