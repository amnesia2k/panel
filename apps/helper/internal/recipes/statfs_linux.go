package recipes

import "syscall"

// freeBytes is the space available to root on the filesystem holding path.
func freeBytes(path string) (int64, error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(path, &st); err != nil {
		return 0, err
	}
	return int64(st.Bfree) * st.Bsize, nil // #nosec G115 -- free block counts fit int64 on any real disk
}
