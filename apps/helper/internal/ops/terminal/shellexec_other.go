//go:build !linux

package terminal

import (
	"fmt"
	"os"
)

// ShellExec only runs on Linux.
func ShellExec([]string) int {
	fmt.Fprintln(os.Stderr, "panel: shell-exec only runs on Linux")
	return 1
}
