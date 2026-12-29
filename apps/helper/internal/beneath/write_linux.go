//go:build linux

package beneath

import (
	"errors"
	"fmt"
	"path"
	"runtime"
	"strings"
	"syscall"
	"unsafe"
)

// Cred is the account a change is made as: the folder's owner (never
// root) for app folders, or the logged-in account in the file explorer,
// whose supplementary groups count too (As).
type Cred struct {
	UID, GID uint32
	// Groups are the account's supplementary groups. asOwner ignores them
	// (an app folder's owner acts with its own group only); As uses them,
	// so membership of www-data or adm opens what it would over SSH.
	Groups []uint32
}

// Owner reports who owns the folder itself.
func (r *Root) Owner() (Cred, error) {
	var st syscall.Stat_t
	if err := syscall.Fstat(r.fd, &st); err != nil {
		return Cred{}, explain(err)
	}
	return Cred{UID: st.Uid, GID: st.Gid}, nil
}

// unchanged asks setfsuid/setfsgid for the current value without changing it.
const unchanged = ^uintptr(0)

// asOwner runs fn on a thread whose filesystem identity is c. The kernel
// drops root's file capabilities (CAP_DAC_OVERRIDE, CAP_CHOWN, CAP_FOWNER)
// while fsuid isn't 0, so every permission check inside fn is the owner's:
// the helper can't write where the owner couldn't. setfsuid, setfsgid and
// raw setgroups change only the calling thread (Go's syscall.Setuid would
// change all of them), so the thread is locked for the duration. If root's
// identity can't be restored, the thread stays locked and Go retires it
// when the goroutine ends, instead of reusing a thread with the wrong ids.
func asOwner(c Cred, fn func() error) error {
	if c.UID == 0 {
		return ErrRoot
	}
	runtime.LockOSThread()
	groups, err := syscall.Getgroups()
	if err != nil {
		runtime.UnlockOSThread()
		return err
	}
	prevGID, _, _ := syscall.RawSyscall(syscall.SYS_SETFSGID, uintptr(c.GID), 0, 0)
	gid := c.GID
	// #nosec G103 -- setgroups takes a pointer to one gid, alive for the call.
	_, _, errno := syscall.RawSyscall(syscall.SYS_SETGROUPS, 1, uintptr(unsafe.Pointer(&gid)), 0)
	prevUID, _, _ := syscall.RawSyscall(syscall.SYS_SETFSUID, uintptr(c.UID), 0, 0)
	nowUID, _, _ := syscall.RawSyscall(syscall.SYS_SETFSUID, unchanged, 0, 0)
	nowGID, _, _ := syscall.RawSyscall(syscall.SYS_SETFSGID, unchanged, 0, 0)
	if errno == 0 && nowUID == uintptr(c.UID) && nowGID == uintptr(c.GID) {
		err = fn()
	} else {
		err = fmt.Errorf("couldn't act as uid %d", c.UID)
	}
	syscall.RawSyscall(syscall.SYS_SETFSUID, prevUID, 0, 0)
	syscall.RawSyscall(syscall.SYS_SETFSGID, prevGID, 0, 0)
	restored := setgroupsRaw(groups) == nil
	backUID, _, _ := syscall.RawSyscall(syscall.SYS_SETFSUID, unchanged, 0, 0)
	if restored && backUID == prevUID {
		runtime.UnlockOSThread()
	}
	return err
}

func setgroupsRaw(groups []int) error {
	gids := make([]uint32, len(groups))
	for i, g := range groups {
		gids[i] = uint32(g) // #nosec G115 -- gids from getgroups fit in 32 bits.
	}
	var p uintptr
	if len(gids) > 0 {
		p = uintptr(unsafe.Pointer(&gids[0])) // #nosec G103 -- alive for the call.
	}
	if _, _, errno := syscall.RawSyscall(syscall.SYS_SETGROUPS, uintptr(len(gids)), p, 0); errno != 0 {
		return errno
	}
	return nil
}

// splitRel opens the folder holding rel (beneath the root) and returns it
// with rel's last name.
func (r *Root) splitRel(rel string) (int, string, error) {
	if rel == "" || !ValidRelPath(rel) {
		return -1, "", ErrOutside
	}
	dir, base := path.Split(rel)
	dir = strings.TrimSuffix(dir, "/")
	if dir == "" {
		dir = "."
	}
	fd, err := openat2(r.fd, dir, syscall.O_RDONLY|syscall.O_DIRECTORY)
	return fd, base, err
}

// Modes for new files and folders (a replaced file keeps its own).
const newFileMode, newDirMode = 0o644, 0o755

// WriteFile replaces rel's content as c. A file c owns outright is
// replaced atomically (a temporary file beside it, renamed over it, same
// mode); a link, a file with other links, or one owned by someone else is
// written in place so it keeps its owner, group and links. A new file is
// created with mode 0644.
func (r *Root) WriteFile(rel string, data []byte, c Cred) error {
	return asOwner(c, func() error {
		dirfd, base, err := r.splitRel(rel)
		if err != nil {
			return err
		}
		defer syscall.Close(dirfd)
		return WriteAt(dirfd, base, data, c.UID, c.GID)
	})
}

// WriteAt replaces base's content in the open folder dirfd, for a writer
// with filesystem ids uid and gid (the thread's current ones). A file the
// writer owns outright is replaced atomically (same mode); a link, a file
// with other links, or one owned by someone else is written in place so it
// keeps its owner, group and links. A new file gets mode 0644.
func WriteAt(dirfd int, base string, data []byte, uid, gid uint32) error {
	st, err := lstatAt(dirfd, base)
	if errors.Is(err, ErrNotFound) {
		return writeNew(dirfd, base, data, newFileMode)
	}
	if err != nil {
		return err
	}
	mode := st.Mode & syscall.S_IFMT
	if mode == syscall.S_IFREG && st.Uid == uid && st.Gid == gid && st.Nlink == 1 {
		return replace(dirfd, base, data, st.Mode&0o7777)
	}
	if mode != syscall.S_IFREG && mode != syscall.S_IFLNK {
		return ErrNotFile
	}
	return writeInPlace(dirfd, base, data)
}

func writeAll(fd int, data []byte) error {
	for len(data) > 0 {
		n, err := syscall.Write(fd, data)
		if err != nil {
			if err == syscall.EINTR {
				continue
			}
			return explain(err)
		}
		data = data[n:]
	}
	return syscall.Fsync(fd)
}

// writeNew creates base, refusing if something appeared there meanwhile.
func writeNew(dirfd int, base string, data []byte, mode uint32) error {
	fd, err := openat2(dirfd, base, syscall.O_WRONLY|syscall.O_CREAT|syscall.O_EXCL|syscall.O_NOFOLLOW)
	if err != nil {
		return existsErr(err)
	}
	defer syscall.Close(fd)
	// The helper's umask (0077) would make it 0600; set the mode outright.
	if err := syscall.Fchmod(fd, mode); err != nil {
		return explain(err)
	}
	return writeAll(fd, data)
}

// tempPrefix names the file a save is written to before it is renamed.
const tempPrefix = ".panel-save-"

func replace(dirfd int, base string, data []byte, mode uint32) error {
	var tmp string
	var fd int
	var err error
	for i := 0; i < 100; i++ {
		tmp = fmt.Sprintf("%s%d-%s", tempPrefix, i, base)
		if len(tmp) > 255 {
			tmp = fmt.Sprintf("%s%d", tempPrefix, i)
		}
		fd, err = openat2(dirfd, tmp, syscall.O_WRONLY|syscall.O_CREAT|syscall.O_EXCL|syscall.O_NOFOLLOW)
		if !errors.Is(err, syscall.EEXIST) {
			break
		}
	}
	if err != nil {
		return explain(err)
	}
	ok := false
	defer func() {
		if !ok {
			_ = syscall.Unlinkat(dirfd, tmp)
		}
	}()
	err = syscall.Fchmod(fd, mode)
	if err == nil {
		err = writeAll(fd, data)
	}
	_ = syscall.Close(fd)
	if err != nil {
		return explain(err)
	}
	if err := syscall.Renameat(dirfd, tmp, dirfd, base); err != nil {
		return explain(err)
	}
	ok = true
	return nil
}

// writeInPlace truncates and rewrites a regular file (following a link
// only while it stays inside the folder).
func writeInPlace(dirfd int, base string, data []byte) error {
	fd, err := openat2(dirfd, base, syscall.O_WRONLY|syscall.O_NONBLOCK|syscall.O_NOCTTY)
	if err != nil {
		return err
	}
	defer syscall.Close(fd)
	var st syscall.Stat_t
	if err := syscall.Fstat(fd, &st); err != nil {
		return explain(err)
	}
	if st.Mode&syscall.S_IFMT != syscall.S_IFREG {
		return ErrNotFile
	}
	if err := syscall.Ftruncate(fd, 0); err != nil {
		return explain(err)
	}
	return writeAll(fd, data)
}

// CreateFile makes an empty file as c.
func (r *Root) CreateFile(rel string, c Cred) error {
	return asOwner(c, func() error {
		dirfd, base, err := r.splitRel(rel)
		if err != nil {
			return err
		}
		defer syscall.Close(dirfd)
		return writeNew(dirfd, base, nil, newFileMode)
	})
}

// Mkdir makes a folder as c, mode 0755.
func (r *Root) Mkdir(rel string, c Cred) error {
	return asOwner(c, func() error {
		dirfd, base, err := r.splitRel(rel)
		if err != nil {
			return err
		}
		defer syscall.Close(dirfd)
		if err := syscall.Mkdirat(dirfd, base, newDirMode); err != nil {
			return existsErr(err)
		}
		fd, err := openat2(dirfd, base, syscall.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW)
		if err != nil {
			return err
		}
		defer syscall.Close(fd)
		return explain(syscall.Fchmod(fd, newDirMode))
	})
}

// renameNoReplace is RENAME_NOREPLACE from linux/fs.h.
const renameNoReplace = 1

// Rename moves from to to as c, refusing when to already exists.
func (r *Root) Rename(from, to string, c Cred) error {
	return asOwner(c, func() error {
		fromfd, fromBase, err := r.splitRel(from)
		if err != nil {
			return err
		}
		defer syscall.Close(fromfd)
		tofd, toBase, err := r.splitRel(to)
		if err != nil {
			return err
		}
		defer syscall.Close(tofd)
		a, err := syscall.BytePtrFromString(fromBase)
		if err != nil {
			return ErrOutside
		}
		b, err := syscall.BytePtrFromString(toBase)
		if err != nil {
			return ErrOutside
		}
		// #nosec G103 -- renameat2 has no wrapper; both names stay alive for the call.
		_, _, errno := syscall.Syscall6(sysRenameat2, uintptr(fromfd), uintptr(unsafe.Pointer(a)),
			uintptr(tofd), uintptr(unsafe.Pointer(b)), renameNoReplace, 0) // #nosec G103 -- see above
		if errno != 0 {
			return existsErr(errno)
		}
		return nil
	})
}

// Remove deletes a file or link, or an empty folder, as c.
func (r *Root) Remove(rel string, c Cred) error {
	return asOwner(c, func() error {
		dirfd, base, err := r.splitRel(rel)
		if err != nil {
			return err
		}
		defer syscall.Close(dirfd)
		st, err := lstatAt(dirfd, base)
		if err != nil {
			return err
		}
		if st.Mode&syscall.S_IFMT == syscall.S_IFDIR {
			if err := unlinkat(dirfd, base, atRemoveDir); err != nil {
				if errors.Is(err, syscall.ENOTEMPTY) || errors.Is(err, syscall.EEXIST) {
					return ErrNotEmpty
				}
				return explain(err)
			}
			return nil
		}
		return explain(unlinkat(dirfd, base, 0))
	})
}

// atRemoveDir is AT_REMOVEDIR from fcntl.h.
const atRemoveDir = 0x200

func unlinkat(dirfd int, name string, flags int) error {
	p, err := syscall.BytePtrFromString(name)
	if err != nil {
		return ErrOutside
	}
	// #nosec G103 -- the name stays alive for the call.
	_, _, errno := syscall.Syscall(syscall.SYS_UNLINKAT, uintptr(dirfd), uintptr(unsafe.Pointer(p)), uintptr(flags))
	if errno != 0 {
		return errno
	}
	return nil
}

func existsErr(err error) error {
	if errors.Is(err, syscall.EEXIST) {
		return ErrExists
	}
	return explain(err)
}
