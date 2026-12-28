//go:build linux

package terminal

import (
	"fmt"
	"os"
	"syscall"
)

// ShellExec is `panel-helper shell-exec <uid> <gid> <shell>`, the first
// thing the terminal's unit runs, already as the account (systemd did
// setgid, initgroups and setuid). It checks that really happened before
// anything of the account's runs, then becomes the login shell. It
// returns an exit code only when it couldn't.
func ShellExec(args []string) int {
	uid, gid, shell, err := shellExecArgs(args)
	if err != nil {
		fmt.Fprintln(os.Stderr, "panel: "+err.Error())
		return 2
	}
	// Compared as int64: ids are 32-bit on Linux, and no conversion can
	// wrap one into another.
	if int64(os.Getuid()) != int64(uid) || int64(os.Geteuid()) != int64(uid) {
		fmt.Fprintf(os.Stderr, "panel: refusing to start the shell: running as uid %d, expected %d\n", os.Getuid(), uid)
		return 1
	}
	if int64(os.Getgid()) != int64(gid) || int64(os.Getegid()) != int64(gid) {
		fmt.Fprintf(os.Stderr, "panel: refusing to start the shell: running as gid %d, expected %d\n", os.Getgid(), gid)
		return 1
	}
	// The drop must be for good: an account that could become root again
	// would not be the account.
	if uid != 0 {
		if err := syscall.Setuid(0); err == nil {
			fmt.Fprintln(os.Stderr, "panel: refusing to start the shell: root could be regained")
			return 1
		}
	}
	err = syscall.Exec(shell, []string{loginArgv0(shell)}, cleanEnv(os.Environ())) // #nosec G204 -- the account's own login shell
	fmt.Fprintf(os.Stderr, "panel: couldn't start %s: %v\n", shell, err)
	return 1
}
