//go:build linux

package databases

import (
	"io/fs"
	"os"
	"syscall"
)

// openNoFollow opens p for reading without following a final symbolic
// link, and without blocking on a FIFO someone left in an app folder.
func openNoFollow(p string) (*os.File, error) {
	return os.OpenFile(p, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0) // #nosec G304 -- found by the scan or checked by checkSqlitePath
}

func fileUID(fi fs.FileInfo) uint32 {
	if st, ok := fi.Sys().(*syscall.Stat_t); ok {
		return st.Uid
	}
	return 0
}

func fileGID(fi fs.FileInfo) uint32 {
	if st, ok := fi.Sys().(*syscall.Stat_t); ok {
		return st.Gid
	}
	return 0
}
