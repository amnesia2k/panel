//go:build linux

package access

import (
	"io/fs"
	"os"
	"syscall"
)

// copyOwner gives path the owner and group of the file it replaces: the
// config is root:panel 0640, so the API can still read it afterwards.
func copyOwner(path string, like fs.FileInfo) error {
	st, ok := like.Sys().(*syscall.Stat_t)
	if !ok {
		return nil
	}
	// #nosec G115 -- uid and gid are uint32; int is 64 bits on every platform the helper ships for.
	return os.Chown(path, int(st.Uid), int(st.Gid))
}
