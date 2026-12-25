//go:build linux

package beneath

// renameat2 isn't in the syscall package's table for arm64.
const sysRenameat2 = 276
