//go:build linux

package beneath

import (
	"errors"
	"fmt"
	"math"
	"os"
	"path"
	"runtime"
	"strconv"
	"sync"
	"syscall"
	"unsafe"
)

// The file explorer (PLAN.md 5.11) walks the whole server, so its lookups
// start at "/" instead of one app folder. They still go through openat2:
// RESOLVE_IN_ROOT makes "/" the root of the walk (an absolute link such
// as /etc/alternatives/editor → /usr/bin/vim.basic resolves the way cd
// resolves it, where RESOLVE_BENEATH would refuse it), and
// RESOLVE_NO_MAGICLINKS refuses /proc/<pid>/fd and /proc/<pid>/root, the
// links that jump into another process's files or root without a path.
const resolveInRoot = 0x10

var (
	rootOnce sync.Once
	rootFD   = -1
	rootErr  error
)

// slash is an O_PATH handle on "/", opened once: the helper's root never
// changes, and a path handle checks nothing until it is used.
func slash() (int, error) {
	rootOnce.Do(func() {
		rootFD, rootErr = syscall.Open("/", oPath|syscall.O_DIRECTORY|syscall.O_CLOEXEC, 0)
	})
	return rootFD, rootErr
}

// OpenAbs opens an absolute path from "/" with the calling thread's
// filesystem identity (see As), following links as cd does except magic
// ones. flags are O_* flags; O_CLOEXEC is added.
func OpenAbs(p string, flags int) (int, error) {
	if !ValidAbsPath(p) {
		return -1, ErrOutside
	}
	root, err := slash()
	if err != nil {
		return -1, explain(err)
	}
	rel := "."
	if p != "/" {
		rel = p[1:]
	}
	return openat2How(root, rel, flags, resolveInRoot|resolveNoMagiclinks)
}

// OpenParent opens the folder holding p (following links) and returns it
// with p's last name, which is never followed by the caller's *at calls.
func OpenParent(p string) (dirfd int, base string, err error) {
	if !ValidAbsPath(p) || p == "/" {
		return -1, "", ErrOutside
	}
	dir, base := path.Split(p)
	if dir != "/" {
		dir = dir[:len(dir)-1]
	}
	fd, err := OpenAbs(dir, syscall.O_RDONLY|syscall.O_DIRECTORY)
	return fd, base, err
}

// OPath is O_PATH: a handle to stat or name a file without opening what
// it is, so a device or FIFO is never touched.
const OPath = oPath

// Reopen opens what fd (an O_PATH handle) names, for reading, as the
// calling thread's identity. Going through /proc/self/fd reopens the very
// same inode that was checked, so nothing can be swapped in between the
// check and the read. The kernel lets a process open its own fd links.
func Reopen(fd int, flags int) (int, error) {
	nfd, err := syscall.Open("/proc/self/fd/"+strconv.Itoa(fd), flags|syscall.O_CLOEXEC|syscall.O_NOCTTY, 0)
	if err != nil {
		return -1, explain(err)
	}
	return nfd, nil
}

// RealPath says where an open file really is, after every link.
func RealPath(fd int) (string, error) {
	p, err := os.Readlink("/proc/self/fd/" + strconv.Itoa(fd))
	if err != nil {
		return "", explain(err)
	}
	return p, nil
}

// ReadlinkAt reads the link name in the open folder dirfd.
func ReadlinkAt(dirfd int, name string) (string, error) {
	p, err := syscall.BytePtrFromString(name)
	if err != nil {
		return "", ErrOutside
	}
	buf := make([]byte, maxPathLen)
	// #nosec G103 -- readlinkat has no wrapper in syscall; both pointers stay alive for the call.
	n, _, errno := syscall.Syscall6(syscall.SYS_READLINKAT, uintptr(dirfd), uintptr(unsafe.Pointer(p)),
		uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)), 0, 0) // #nosec G103 -- see above
	if errno != 0 {
		return "", explain(errno)
	}
	return string(buf[:n]), nil
}

// Explain turns a kernel error into one of this package's errors.
func Explain(err error) error { return explain(err) }

// FSIdentity reports the calling thread's filesystem uid and gid. Only
// meaningful on a locked thread; tests use it to check As restored root.
func FSIdentity() (uid, gid uint32) {
	u, _, _ := syscall.RawSyscall(syscall.SYS_SETFSUID, unchanged, 0, 0)
	g, _, _ := syscall.RawSyscall(syscall.SYS_SETFSGID, unchanged, 0, 0)
	return uint32(u), uint32(g) // #nosec G115 -- the kernel's ids are 32-bit.
}

// As runs fn on a locked OS thread whose filesystem identity is c: its uid,
// its gid and its supplementary groups, so every permission check in fn is
// the one the kernel makes for that account over SSH (ls, cat, cp). A uid
// of 0 runs fn as root, unchanged.
//
// The kernel drops root's file capabilities (CAP_DAC_OVERRIDE,
// CAP_DAC_READ_SEARCH, CAP_CHOWN, CAP_FOWNER) while the fsuid isn't 0, and
// gives them back when it is again. setfsuid, setfsgid and the raw
// setgroups system call change only the calling thread (Go's
// syscall.Setgroups would change every thread), hence the lock. Root's
// identity is put back in a deferred call, so it is restored even when fn
// panics; if it can't be, the thread stays locked and Go retires it when
// the goroutine ends rather than reuse a thread with the wrong ids. The Go
// runtime starts new threads from a clean template thread while one is
// locked, so the switched ids never spread.
func As(c Cred, fn func() error) (err error) {
	if c.UID == 0 {
		return fn()
	}
	runtime.LockOSThread()
	groups, err := syscall.Getgroups()
	if err != nil {
		runtime.UnlockOSThread()
		return err
	}
	prevGID, _, _ := syscall.RawSyscall(syscall.SYS_SETFSGID, uintptr(c.GID), 0, 0)
	prevUID := unchanged
	defer func() {
		if prevUID != unchanged {
			syscall.RawSyscall(syscall.SYS_SETFSUID, prevUID, 0, 0)
		}
		syscall.RawSyscall(syscall.SYS_SETFSGID, prevGID, 0, 0)
		restored := setgroupsRaw(groups) == nil
		uid, _, _ := syscall.RawSyscall(syscall.SYS_SETFSUID, unchanged, 0, 0)
		gid, _, _ := syscall.RawSyscall(syscall.SYS_SETFSGID, unchanged, 0, 0)
		if restored && (prevUID == unchanged || uid == prevUID) && gid == prevGID {
			runtime.UnlockOSThread()
		}
	}()
	gids := withGID(c.Groups, c.GID)
	if err := setgroups32(gids); err != nil {
		return fmt.Errorf("couldn't take on the groups of uid %d: %w", c.UID, err)
	}
	prevUID, _, _ = syscall.RawSyscall(syscall.SYS_SETFSUID, uintptr(c.UID), 0, 0)
	nowUID, _, _ := syscall.RawSyscall(syscall.SYS_SETFSUID, unchanged, 0, 0)
	nowGID, _, _ := syscall.RawSyscall(syscall.SYS_SETFSGID, unchanged, 0, 0)
	if nowUID != uintptr(c.UID) || nowGID != uintptr(c.GID) {
		return fmt.Errorf("couldn't act as uid %d", c.UID)
	}
	return fn()
}

// withGID puts the primary group in the list, as login does.
func withGID(groups []uint32, gid uint32) []uint32 {
	out := make([]uint32, 0, len(groups)+1)
	out = append(out, gid)
	for _, g := range groups {
		if g != gid {
			out = append(out, g)
		}
	}
	return out
}

func setgroups32(gids []uint32) error {
	var p uintptr
	if len(gids) > 0 {
		p = uintptr(unsafe.Pointer(&gids[0])) // #nosec G103 -- alive for the call.
	}
	if _, _, errno := syscall.RawSyscall(syscall.SYS_SETGROUPS, uintptr(len(gids)), p, 0); errno != 0 {
		return errno
	}
	return nil
}

// OpenBeneath opens rel (a clean relative path, see ValidRelPath) inside
// the open folder dirfd, never leaving it: the file explorer's walks and
// archive extraction reach every name this way, so a link planted in a
// tree can't lead a copy, a chmod -R or an unpacked archive elsewhere.
func OpenBeneath(dirfd int, rel string, flags int) (int, error) {
	if rel == "" {
		rel = "."
	} else if !ValidRelPath(rel) {
		return -1, ErrOutside
	}
	return openat2(dirfd, rel, flags)
}

// Stat is what the file explorer needs from fstat.
type Stat = syscall.Stat_t

// LstatAt stats name in the open folder dirfd without following it.
func LstatAt(dirfd int, name string) (Stat, error) { return lstatAt(dirfd, name) }

// NewFileAt creates base (mode 0644, never over something already there)
// and writes data to it.
func NewFileAt(dirfd int, base string, data []byte) error {
	return writeNew(dirfd, base, data, newFileMode)
}

// MkdirAt makes the folder base, mode 0755 whatever the umask.
func MkdirAt(dirfd int, base string) error {
	if err := syscall.Mkdirat(dirfd, base, newDirMode); err != nil {
		return existsErr(err)
	}
	fd, err := openat2(dirfd, base, syscall.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW)
	if err != nil {
		return err
	}
	defer syscall.Close(fd)
	return explain(syscall.Fchmod(fd, newDirMode))
}

// RenameAt moves from (in fromfd) to to (in tofd), never over something:
// renameat2 with RENAME_NOREPLACE. A move to another file system returns
// syscall.EXDEV untranslated, so the caller can copy instead.
func RenameAt(fromfd int, from string, tofd int, to string) error {
	a, err := syscall.BytePtrFromString(from)
	if err != nil {
		return ErrOutside
	}
	b, err := syscall.BytePtrFromString(to)
	if err != nil {
		return ErrOutside
	}
	// #nosec G103 -- renameat2 has no wrapper; both names stay alive for the call.
	_, _, errno := syscall.Syscall6(sysRenameat2, uintptr(fromfd), uintptr(unsafe.Pointer(a)),
		uintptr(tofd), uintptr(unsafe.Pointer(b)), renameNoReplace, 0) // #nosec G103 -- see above
	switch {
	case errno == 0:
		return nil
	case errno == syscall.EXDEV:
		return errno
	}
	return existsErr(errno)
}

// UnlinkAt removes name from the open folder dirfd: a folder (empty) when
// dir is set, anything else otherwise. A link is removed, not followed.
func UnlinkAt(dirfd int, name string, dir bool) error {
	flags := 0
	if dir {
		flags = atRemoveDir
	}
	err := unlinkat(dirfd, name, flags)
	if errors.Is(err, syscall.ENOTEMPTY) || errors.Is(err, syscall.EEXIST) {
		return ErrNotEmpty
	}
	if err != nil {
		return explain(err)
	}
	return nil
}

// SymlinkAt makes the link name → target in the open folder dirfd.
func SymlinkAt(target string, dirfd int, name string) error {
	t, err := syscall.BytePtrFromString(target)
	if err != nil {
		return ErrOutside
	}
	n, err := syscall.BytePtrFromString(name)
	if err != nil {
		return ErrOutside
	}
	// #nosec G103 -- symlinkat has no wrapper; both names stay alive for the call.
	_, _, errno := syscall.Syscall(syscall.SYS_SYMLINKAT, uintptr(unsafe.Pointer(t)), uintptr(dirfd), uintptr(unsafe.Pointer(n))) // #nosec G103 -- see above
	if errno != 0 {
		return existsErr(errno)
	}
	return nil
}

// ChmodFD changes the mode of what the O_PATH handle fd names (fchmod
// refuses path handles; the /proc/self/fd link reaches the same inode).
// The permission check is the calling thread's: only the owner, or root.
func ChmodFD(fd int, perm uint32) error {
	return explain(syscall.Chmod("/proc/self/fd/"+strconv.Itoa(fd), perm))
}

// atEmptyPath is AT_EMPTY_PATH: act on dirfd itself.
const atEmptyPath = 0x1000

// atSymlinkNofollow is AT_SYMLINK_NOFOLLOW.
const atSymlinkNofollow = 0x100

// ChownFD changes the owner of what fd (an O_PATH handle) names.
func ChownFD(fd int, uid, gid uint32) error {
	u, g, err := chownIDs(uid, gid)
	if err != nil {
		return err
	}
	return explain(syscall.Fchownat(fd, "", u, g, atEmptyPath))
}

// chownIDs converts ids for syscall.Fchownat, which takes int. Ids past
// MaxInt32 would wrap negative on a 32-bit build (and -1 means "leave it
// alone"), so they are refused; useradd never hands them out.
func chownIDs(uid, gid uint32) (int, int, error) {
	if uid > math.MaxInt32 || gid > math.MaxInt32 {
		return 0, 0, syscall.EINVAL
	}
	return int(uid), int(gid), nil
}

// LchownAt changes the owner of name in dirfd, a link itself rather than
// its target (chown -R never follows links inside the tree).
func LchownAt(dirfd int, name string, uid, gid uint32) error {
	u, g, err := chownIDs(uid, gid)
	if err != nil {
		return err
	}
	return explain(syscall.Fchownat(dirfd, name, u, g, atSymlinkNofollow))
}
