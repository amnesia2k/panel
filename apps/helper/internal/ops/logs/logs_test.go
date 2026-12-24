package logs

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

func TestJournalArgs(t *testing.T) {
	unit, prio, since, after := "nginx", 3, protocol.LogsJournalParamsSinceA1H, "s=abc"
	got := strings.Join(JournalArgs(protocol.LogsJournalParams{Lines: 200, Unit: &unit, Priority: &prio, Since: &since, After: &after}), " ")
	want := "--output=json --no-pager --quiet --lines=200 --unit=nginx --priority=0..3 --since=-1h --after-cursor=s=abc"
	if got != want {
		t.Fatalf("args = %s", got)
	}
	boot := protocol.LogsJournalParamsSinceBoot
	if got := strings.Join(JournalArgs(protocol.LogsJournalParams{Lines: 1, Since: &boot}), " "); !strings.HasSuffix(got, "--boot") {
		t.Fatalf("boot = %s", got)
	}
}

func TestParseJournal(t *testing.T) {
	raw := `{"__REALTIME_TIMESTAMP":"1766397600000000","__CURSOR":"c1","_SYSTEMD_UNIT":"nginx.service","PRIORITY":"3","MESSAGE":"bind() failed"}
{"__REALTIME_TIMESTAMP":"1766397601000000","__CURSOR":"c2","SYSLOG_IDENTIFIER":"kernel","MESSAGE":[104,105]}
not json
`
	entries, cursor := ParseJournal([]byte(raw))
	if cursor != "c2" || len(entries) != 2 {
		t.Fatalf("entries = %+v, cursor = %s", entries, cursor)
	}
	if entries[0].Unit != "nginx.service" || entries[0].Priority != 3 || entries[0].Time != "2025-12-22T10:00:00Z" {
		t.Errorf("first = %+v", entries[0])
	}
	if entries[1].Unit != "kernel" || entries[1].Message != "hi" || entries[1].Priority != 6 {
		t.Errorf("second = %+v", entries[1])
	}
}

func TestJournalKeepsCursorWhenNothingNew(t *testing.T) {
	s := &Service{Run: func(context.Context, string, ...string) ([]byte, error) { return nil, nil }}
	after := "c9"
	out, err := s.Journal(context.Background(), rpc.Caller{}, protocol.LogsJournalParams{Lines: 10, After: &after})
	if err != nil || out.Cursor == nil || *out.Cursor != "c9" || len(out.Entries) != 0 {
		t.Fatalf("out = %+v, %v", out, err)
	}
}

func TestAllowedRoot(t *testing.T) {
	ok := map[string][2]string{
		"/var/log/nginx/access.log":          {"/var/log", "nginx/access.log"},
		"/root/.pm2/logs/api-out.log":        {"/root/.pm2/logs", "api-out.log"},
		"/home/ola/.pm2/logs/shop-error.log": {"/home/ola/.pm2/logs", "shop-error.log"},
	}
	for p, want := range ok {
		root, rel, good := AllowedRoot(p)
		if !good || root != want[0] || rel != want[1] {
			t.Errorf("AllowedRoot(%s) = %s %s %v", p, root, rel, good)
		}
	}
	for _, p := range []string{"/etc/shadow", "/var/log/../../etc/shadow", "/var/log", "/home/ola/.ssh/id_ed25519", "/home/../root/.pm2/logs/x", "var/log/syslog", "/home/ola/.pm2/logs/"} {
		if _, _, good := AllowedRoot(p); good {
			t.Errorf("%s should be refused", p)
		}
	}
}

func TestLastLines(t *testing.T) {
	if text, cut := LastLines([]byte("a\nb\nc\n"), 2, false); text != "b\nc\n" || !cut {
		t.Fatalf("got %q %v", text, cut)
	}
	if text, cut := LastLines([]byte("tial\nb\n"), 10, true); text != "b\n" || !cut {
		t.Fatalf("partial first line: %q %v", text, cut)
	}
	if text, cut := LastLines([]byte("a\nb"), 5, false); text != "a\nb" || cut {
		t.Fatalf("no newline at end: %q %v", text, cut)
	}
}

func TestFilesAndSchedules(t *testing.T) {
	root := t.TempDir()
	write := func(p, content string) {
		full := filepath.Join(root, filepath.FromSlash(p))
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("var/log/syslog", "x")
	write("var/log/syslog.2.gz", "x")
	write("var/log/wtmp", "x")
	write("var/log/nginx/access.log", "x")
	write("var/log/journal/abc/system.journal", "x")
	write("home/ola/.pm2/logs/api-out.log", "x")
	write("etc/crontab", "SHELL=/bin/sh\n# m h dom mon dow user command\n17 * * * * root cd / && run-parts --report /etc/cron.hourly\n")
	write("etc/cron.d/certbot", "0 */12 * * * root certbot -q renew\n")
	write("etc/cron.d/x.dpkg-old", "0 0 * * * root old\n")
	write("var/spool/cron/crontabs/ola", "MAILTO=\"\"\n@reboot /home/ola/start.sh\n*/5 * * * * curl -s localhost/health\n")

	s := &Service{Root: root, Run: func(context.Context, string, ...string) ([]byte, error) {
		return []byte(`[{"unit":"apt-daily.timer","activates":"apt-daily.service","next":1766397600000000,"last":null}]`), nil
	}}
	files, err := s.Files(context.Background(), rpc.Caller{}, rpc.NoParams{})
	if err != nil {
		t.Fatal(err)
	}
	paths := map[string]protocol.LogFileGroup{}
	for _, f := range files.Files {
		paths[f.Path] = f.Group
	}
	if len(paths) != 3 || paths["/var/log/syslog"] != "system" || paths["/var/log/nginx/access.log"] != "nginx" || paths["/home/ola/.pm2/logs/api-out.log"] != "pm2" {
		t.Fatalf("files = %v", paths)
	}

	sched, err := s.Schedules(context.Background(), rpc.Caller{}, rpc.NoParams{})
	if err != nil {
		t.Fatal(err)
	}
	if len(sched.Timers) != 1 || sched.Timers[0].Next == nil || sched.Timers[0].Last != nil {
		t.Fatalf("timers = %+v", sched.Timers)
	}
	if len(sched.Cron) != 4 {
		t.Fatalf("cron = %+v", sched.Cron)
	}
	if c := sched.Cron[0]; c.User != "root" || c.Schedule != "17 * * * *" || !strings.HasPrefix(c.Command, "cd / &&") {
		t.Errorf("crontab = %+v", c)
	}
	if c := sched.Cron[2]; c.User != "ola" || c.Schedule != "@reboot" || c.Command != "/home/ola/start.sh" {
		t.Errorf("user crontab = %+v", c)
	}
}
