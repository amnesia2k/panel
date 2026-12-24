//go:build linux

package recipes

import (
	"os"
	"syscall"
)

// openNoFollow opens a file for reading, refusing a symlink as the last
// step and never waiting on a FIFO planted where a file was.
func openNoFollow(name string) (*os.File, error) {
	return os.OpenFile(name, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0) // #nosec G304 -- read-only, checked by the caller.
}
