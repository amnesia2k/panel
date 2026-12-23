//go:build linux

package recipes

import (
	"io/fs"
	"os/user"
	"strconv"
	"syscall"
)

// fileOwner names a file's owner, or its uid if no account has it.
func fileOwner(info fs.FileInfo) string {
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return ""
	}
	uid := strconv.FormatUint(uint64(st.Uid), 10)
	if u, err := user.LookupId(uid); err == nil {
		return u.Username
	}
	return uid
}
