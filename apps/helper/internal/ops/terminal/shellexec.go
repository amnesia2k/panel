package terminal

import (
	"fmt"
	"path"
	"strconv"
	"strings"
)

// droppedEnv are variables systemd adds for a service that a shell over
// SSH wouldn't have.
var droppedEnv = map[string]bool{"INVOCATION_ID": true, "SYSTEMD_EXEC_PID": true}

// shellExecArgs parses `shell-exec <uid> <gid> <shell>`.
func shellExecArgs(args []string) (uid, gid uint32, shell string, err error) {
	if len(args) != 3 {
		return 0, 0, "", fmt.Errorf("usage: panel-helper shell-exec <uid> <gid> <shell>")
	}
	u, err := strconv.ParseUint(args[0], 10, 32)
	if err != nil {
		return 0, 0, "", fmt.Errorf("bad uid %q", args[0])
	}
	g, err := strconv.ParseUint(args[1], 10, 32)
	if err != nil {
		return 0, 0, "", fmt.Errorf("bad gid %q", args[1])
	}
	if !strings.HasPrefix(args[2], "/") {
		return 0, 0, "", fmt.Errorf("the shell must be an absolute path")
	}
	return uint32(u), uint32(g), args[2], nil
}

// loginArgv0 is how login and sshd start a login shell: its name with a
// dash in front ("-zsh"), which makes it read .zprofile or .bash_profile.
func loginArgv0(shell string) string { return "-" + path.Base(shell) }

// cleanEnv drops what systemd added that a login shell shouldn't see.
func cleanEnv(env []string) []string {
	out := make([]string, 0, len(env))
	for _, e := range env {
		name, _, _ := strings.Cut(e, "=")
		if !droppedEnv[name] {
			out = append(out, e)
		}
	}
	return out
}
