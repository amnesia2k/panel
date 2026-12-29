//go:build linux

package terminal

import (
	"os"
	"syscall"
)

// SystemStat stats a folder for the start-folder check.
func SystemStat(p string) (DirStat, error) {
	info, err := os.Stat(p)
	if err != nil {
		return DirStat{}, err
	}
	st, _ := info.Sys().(*syscall.Stat_t)
	out := DirStat{IsDir: info.IsDir(), Mode: info.Mode()}
	if st != nil {
		out.UID, out.GID = st.Uid, st.Gid
	}
	return out, nil
}
