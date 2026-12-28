//go:build linux

package terminal

import (
	"os"
	"strconv"
	"syscall"
)

// killSession ends what a hang-up left of a shell's session. It only
// touches the shell when it is still the same process (pid and start
// time), and only walks its session when the shell leads it, so a reused
// pid never makes the helper kill a stranger.
func killSession(shell procID, fg int) {
	if fg > 1 {
		_ = syscall.Kill(-fg, syscall.SIGKILL)
	}
	if shell.pid <= 1 {
		return
	}
	sid, start, ok := procStat(shell.pid)
	if !ok || start != shell.start {
		return
	}
	_ = syscall.Kill(-shell.pid, syscall.SIGKILL)
	_ = syscall.Kill(shell.pid, syscall.SIGKILL)
	if sid != shell.pid {
		return
	}
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return
	}
	for _, e := range entries {
		pid, err := strconv.Atoi(e.Name())
		if err != nil || pid <= 1 {
			continue
		}
		if s, _, ok := procStat(pid); ok && s == sid {
			_ = syscall.Kill(pid, syscall.SIGKILL)
		}
	}
}
