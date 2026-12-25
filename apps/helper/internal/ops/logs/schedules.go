package logs

import (
	"context"
	"os"
	"slices"
	"strings"

	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// maxCrontabBytes skips anything that can't be a real crontab.
const maxCrontabBytes = 256 << 10

// Schedules lists systemd timers and cron jobs, read-only.
func (s *Service) Schedules(ctx context.Context, _ rpc.Caller, _ rpc.NoParams) (protocol.SystemSchedulesResult, error) {
	out := protocol.SystemSchedulesResult{Timers: []protocol.SystemTimer{}, Cron: []protocol.CronJob{}}
	if raw, err := s.Run(ctx, systemctlBin, "list-timers", "--all", "--output=json", "--no-pager"); err == nil {
		out.Timers = ParseTimers(raw)
	}
	out.Cron = append(out.Cron, s.crontab("/etc/crontab", "")...)
	for _, name := range s.names("/etc/cron.d") {
		out.Cron = append(out.Cron, s.crontab("/etc/cron.d/"+name, "")...)
	}
	for _, user := range s.names("/var/spool/cron/crontabs") {
		if validUser(user) {
			out.Cron = append(out.Cron, s.crontab("/var/spool/cron/crontabs/"+user, user)...)
		}
	}
	return out, nil
}

// names lists the regular files in dir, skipping dpkg leftovers and
// dotfiles (cron ignores those too).
func (s *Service) names(dir string) []string {
	entries, err := os.ReadDir(s.Root + dir)
	if err != nil {
		return nil
	}
	var out []string
	for _, e := range entries {
		n := e.Name()
		if !e.Type().IsRegular() || strings.HasPrefix(n, ".") || strings.Contains(n, ".dpkg-") {
			continue
		}
		out = append(out, n)
	}
	slices.Sort(out)
	return out
}

func (s *Service) crontab(file, user string) []protocol.CronJob {
	info, err := os.Lstat(s.Root + file)
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxCrontabBytes {
		return nil
	}
	// #nosec G304 -- a fixed cron path or a name read from a fixed cron
	// directory, never a caller's input; Lstat above refused links.
	content, err := os.ReadFile(s.Root + file)
	if err != nil {
		return nil
	}
	return ParseCrontab(file, content, user)
}
