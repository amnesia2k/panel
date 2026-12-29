//go:build linux

package beneath

import (
	"errors"
	"io"
	"os"
	"syscall"
	"time"
	"unsafe"
)

// openat2 isn't in the syscall package. Its number is 437 on every
// architecture (system calls added since Linux 5.1 share one table), and
// the panel supports amd64 and arm64.
const sysOpenat2 = 437

// RESOLVE_* flags from linux/openat2.h.
const (
	resolveNoMagiclinks = 0x02 // no /proc/<pid>/fd-style jumps
	resolveBeneath      = 0x08 // never leave the starting folder
)

// openHow is struct open_how.
type openHow struct {
	flags, mode, resolve uint64
}

// Root is one open folder; every read happens beneath it.
type Root struct {
	fd int
}

// Open opens dir itself, refusing a link in its place.
func Open(dir string) (*Root, error) {
	fd, err := syscall.Open(dir, syscall.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW|syscall.O_CLOEXEC, 0)
	if err != nil {
		return nil, explain(err)
	}
	return &Root{fd: fd}, nil
}

// Close releases the folder.
func (r *Root) Close() error { return syscall.Close(r.fd) }

func (r *Root) open(rel string, flags int) (int, error) {
	if rel == "" {
		rel = "."
	} else if !ValidRelPath(rel) {
		return -1, ErrOutside
	}
	return openat2(r.fd, rel, flags)
}

// openat2 opens name beneath the folder dirfd.
func openat2(dirfd int, name string, flags int) (int, error) {
	return openat2How(dirfd, name, flags, resolveBeneath|resolveNoMagiclinks)
}

// openat2How is openat2 with the RESOLVE_* flags given.
func openat2How(dirfd int, name string, flags int, resolve uint64) (int, error) {
	p, err := syscall.BytePtrFromString(name)
	if err != nil {
		return -1, ErrOutside
	}
	// #nosec G115 -- flags are the package's own O_* constants, never negative.
	how := openHow{flags: uint64(flags | syscall.O_CLOEXEC), resolve: resolve}
	for {
		// #nosec G103 -- openat2 has no wrapper in syscall: it takes pointers to
		// the path and to struct open_how, both alive for the whole call.
		fd, _, errno := syscall.Syscall6(sysOpenat2, uintptr(dirfd), uintptr(unsafe.Pointer(p)),
			uintptr(unsafe.Pointer(&how)), unsafe.Sizeof(how), 0, 0) // #nosec G103 -- see above
		if errno == syscall.EINTR {
			continue
		}
		if errno != 0 {
			return -1, explain(errno)
		}
		return int(fd), nil
	}
}

// O_PATH from fcntl.h (the same on amd64 and arm64): a handle to stat a
// name, a link included, without opening what it points to.
const oPath = 0x200000

// lstatAt reads one entry's type, size and time without following it.
func lstatAt(dirfd int, name string) (syscall.Stat_t, error) {
	var st syscall.Stat_t
	fd, err := openat2(dirfd, name, oPath|syscall.O_NOFOLLOW)
	if err != nil {
		return st, err
	}
	defer syscall.Close(fd)
	err = syscall.Fstat(fd, &st)
	return st, err
}

// List names what a folder holds, up to max entries (truncated says more
// were left out), without following links.
func (r *Root) List(rel string, max int) (entries []Entry, truncated bool, err error) {
	fd, err := r.open(rel, syscall.O_RDONLY|syscall.O_DIRECTORY)
	if err != nil {
		return nil, false, err
	}
	f := os.NewFile(uintptr(fd), rel)
	defer f.Close()
	names, err := f.Readdirnames(max + 1)
	if err != nil && !errors.Is(err, io.EOF) {
		return nil, false, explain(err)
	}
	if len(names) > max {
		names, truncated = names[:max], true
	}
	entries = make([]Entry, 0, len(names))
	for _, name := range names {
		st, err := lstatAt(fd, name)
		if err != nil {
			continue // removed while listing
		}
		entries = append(entries, Entry{Name: name, Kind: kind(st.Mode), Size: st.Size,
			Modified: time.Unix(st.Mtim.Sec, st.Mtim.Nsec).UTC()})
	}
	SortEntries(entries)
	return entries, truncated, nil
}

func kind(mode uint32) string {
	switch mode & syscall.S_IFMT {
	case syscall.S_IFDIR:
		return KindDir
	case syscall.S_IFREG:
		return KindFile
	case syscall.S_IFLNK:
		return KindLink
	}
	return KindOther
}

// Read returns up to max bytes of a regular file and its full size. A link
// inside the folder is followed only while it stays inside.
func (r *Root) Read(rel string, max int64) (data []byte, size int64, err error) {
	// O_NONBLOCK: a FIFO planted where a file was must not hang the helper.
	fd, err := r.open(rel, syscall.O_RDONLY|syscall.O_NONBLOCK|syscall.O_NOCTTY)
	if err != nil {
		return nil, 0, err
	}
	f := os.NewFile(uintptr(fd), rel)
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, 0, explain(err)
	}
	if info.IsDir() {
		return nil, 0, ErrIsFolder
	}
	if !info.Mode().IsRegular() {
		return nil, 0, ErrNotFile
	}
	data, err = io.ReadAll(io.LimitReader(f, max))
	if err != nil {
		return nil, 0, explain(err)
	}
	return data, info.Size(), nil
}

// ReadTail returns up to the last max bytes of a regular file and its full
// size, for log files where the newest lines are at the end. The same
// rules as Read apply.
func (r *Root) ReadTail(rel string, max int64) (data []byte, size int64, err error) {
	fd, err := r.open(rel, syscall.O_RDONLY|syscall.O_NONBLOCK|syscall.O_NOCTTY)
	if err != nil {
		return nil, 0, err
	}
	f := os.NewFile(uintptr(fd), rel)
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, 0, explain(err)
	}
	if info.IsDir() {
		return nil, 0, ErrIsFolder
	}
	if !info.Mode().IsRegular() {
		return nil, 0, ErrNotFile
	}
	if start := info.Size() - max; start > 0 {
		if _, err := f.Seek(start, io.SeekStart); err != nil {
			return nil, 0, explain(err)
		}
	}
	data, err = io.ReadAll(io.LimitReader(f, max))
	if err != nil {
		return nil, 0, explain(err)
	}
	return data, info.Size(), nil
}

// explain turns the kernel's answer into an error the page can show.
func explain(err error) error {
	var errno syscall.Errno
	if !errors.As(err, &errno) {
		return err
	}
	switch errno {
	case syscall.EXDEV, syscall.ELOOP:
		return ErrOutside
	case syscall.ENOENT:
		return ErrNotFound
	case syscall.ENOTDIR:
		return ErrNotFolder
	case syscall.ENOSYS:
		return ErrUnsupported
	case syscall.EACCES, syscall.EPERM:
		return ErrDenied
	case syscall.EROFS:
		return ErrReadOnly
	}
	return err
}
