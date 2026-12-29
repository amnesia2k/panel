//go:build linux

package explorer

import (
	"context"
	"errors"
	"io"
	"os"
	"path"
	"syscall"
	"time"

	"panel/helper/internal/beneath"
	"panel/helper/internal/protocol"
)

// fileStat is what the explorer keeps from fstat.
type fileStat struct {
	mode       uint32
	uid, gid   uint32
	size       int64
	blocks     int64
	nlink      uint64
	dev, ino   uint64
	mtime      time.Time
	atime      time.Time
	ctime      time.Time
	isDir      bool
	isRegular  bool
	isLink     bool
	permission uint32
}

func toStat(st *syscall.Stat_t) fileStat {
	t := st.Mode & syscall.S_IFMT
	return fileStat{
		mode: st.Mode, uid: st.Uid, gid: st.Gid, size: st.Size, blocks: st.Blocks,
		nlink: uint64(st.Nlink), dev: uint64(st.Dev), ino: st.Ino, // #nosec G115 -- kernel counters, never negative.
		mtime: time.Unix(st.Mtim.Sec, st.Mtim.Nsec).UTC(), atime: time.Unix(st.Atim.Sec, st.Atim.Nsec).UTC(),
		ctime: time.Unix(st.Ctim.Sec, st.Ctim.Nsec).UTC(),
		isDir: t == syscall.S_IFDIR, isRegular: t == syscall.S_IFREG, isLink: t == syscall.S_IFLNK,
		permission: st.Mode & 0o7777,
	}
}

func (st fileStat) kind() protocol.FilesKind {
	switch {
	case st.isDir:
		return protocol.FilesKindDir
	case st.isRegular:
		return protocol.FilesKindFile
	case st.isLink:
		return protocol.FilesKindLink
	}
	return protocol.FilesKindOther
}

// otherType names a special file the way the page shows it.
func (st fileStat) otherType() string {
	switch st.mode & syscall.S_IFMT {
	case syscall.S_IFSOCK:
		return "socket"
	case syscall.S_IFIFO:
		return "fifo"
	case syscall.S_IFCHR:
		return "char device"
	case syscall.S_IFBLK:
		return "block device"
	}
	return ""
}

func fstatFD(fd int) (fileStat, error) {
	var st syscall.Stat_t
	if err := syscall.Fstat(fd, &st); err != nil {
		return fileStat{}, beneath.Explain(err)
	}
	return toStat(&st), nil
}

// openPath opens p as a path handle, following links (cd's way), and
// stats it. Nothing is read: a device or FIFO is only ever named.
func openPath(p string) (int, fileStat, error) {
	fd, err := beneath.OpenAbs(p, beneath.OPath)
	if err != nil {
		return -1, fileStat{}, err
	}
	st, err := fstatFD(fd)
	if err != nil {
		_ = syscall.Close(fd)
		return -1, fileStat{}, err
	}
	return fd, st, nil
}

// lstatPath stats p itself: a link is not followed.
func lstatPath(p string) (fileStat, error) {
	fd, err := beneath.OpenAbs(p, beneath.OPath|syscall.O_NOFOLLOW)
	if err != nil {
		return fileStat{}, err
	}
	defer syscall.Close(fd)
	return fstatFD(fd)
}

// readLink reads where the link p points.
func readLink(p string) (string, error) {
	dirfd, base, err := beneath.OpenParent(p)
	if err != nil {
		return "", err
	}
	defer syscall.Close(dirfd)
	return beneath.ReadlinkAt(dirfd, base)
}

// realPathOf says where p really is, after every link.
func realPathOf(p string) (string, error) {
	fd, _, err := openPath(p)
	if err != nil {
		return "", err
	}
	defer syscall.Close(fd)
	return beneath.RealPath(fd)
}

// openRegular opens a regular file for reading: an O_PATH handle first,
// checked with fstat, then the same inode reopened. Devices, FIFOs and
// sockets are never opened (reading /dev/zero or a FIFO would hang).
func openRegular(p string) (*os.File, fileStat, string, error) {
	pfd, st, err := openPath(p)
	if err != nil {
		return nil, st, "", err
	}
	defer syscall.Close(pfd)
	real, _ := beneath.RealPath(pfd)
	if st.isDir {
		return nil, st, real, beneath.ErrIsFolder
	}
	if !st.isRegular {
		return nil, st, real, beneath.ErrNotFile
	}
	fd, err := beneath.Reopen(pfd, syscall.O_RDONLY|syscall.O_NONBLOCK)
	if err != nil {
		return nil, st, real, err
	}
	return os.NewFile(uintptr(fd), p), st, real, nil
}

// readUpTo reads at most max bytes. /proc files report a size of 0, so
// the size is never trusted to stop the read.
func readUpTo(f *os.File, max int64) ([]byte, error) {
	data, err := io.ReadAll(io.LimitReader(f, max))
	if err != nil {
		return nil, beneath.Explain(err)
	}
	return data, nil
}

// isDir reports (as root) whether p is a folder; for the app-folder rule.
func isDir(p string) bool {
	st, err := lstatPath(p)
	return err == nil && st.isDir
}

// ownerOf reports (as root) who owns the folder p itself.
func ownerOf(p string) (uint32, uint32, bool) {
	st, err := lstatPath(p)
	if err != nil {
		return 0, 0, false
	}
	return st.uid, st.gid, true
}

// deniedAt explains a Permission denied: the first folder on the way to p
// the account can't pass (no x), or p itself (no r), with ls -ld's facts,
// stated as root.
func deniedAt(a actor, p string) *protocol.FilesDenied {
	culprit := p
	_ = beneath.As(a.cred, func() error {
		prev := "/"
		for _, q := range prefixes(p) {
			fd, err := beneath.OpenAbs(q, beneath.OPath)
			if errors.Is(err, beneath.ErrDenied) {
				culprit = prev
				return nil
			}
			if err == nil {
				_ = syscall.Close(fd)
			}
			prev = q
		}
		return nil
	})
	st, err := lstatPath(culprit)
	if err != nil {
		return nil
	}
	var n names
	return &protocol.FilesDenied{Path: culprit, Owner: n.user(st.uid), Group: n.group(st.gid), Perm: int(st.permission), As: a.name}
}

// prefixes lists /a, /a/b, /a/b/c for /a/b/c.
func prefixes(p string) []string {
	if p == "/" {
		return []string{"/"}
	}
	var out []string
	for i := 1; i < len(p); i++ {
		if p[i] == '/' {
			out = append(out, p[:i])
		}
	}
	return append(out, p)
}

// ─── Walking a tree ───────────────────────────────────────────────────────

// walker visits everything under a folder through file descriptors,
// never following a link and staying on the folder's own file system
// (find -xdev): folder sizes, previews, recursive chmod and chown, copies
// and deletes all walk this way, as the account in use.
type walker struct {
	ctx context.Context
	dev uint64
	// skip leaves out a path (and what's under it): Panel's secrets.
	skip func(p string) bool
	// visit is told about each entry; for a folder, false skips its contents.
	visit func(parentfd int, p, name string, st fileStat) (bool, error)
	// leave runs after a folder's contents (rm -r removes the folder then).
	leave func(parentfd int, p, name string) error
	// denied counts folders the account couldn't open.
	denied int
	// limit stops the walk after this many entries (0: no limit).
	limit int
	seen  int
}

var errWalkLimit = errors.New("walk limit")

// walk visits the contents of the open folder fd (at path p). fd stays
// the caller's.
func (w *walker) walk(fd int, p string) error {
	dup, err := syscall.Dup(fd)
	if err != nil {
		return beneath.Explain(err)
	}
	f := os.NewFile(uintptr(dup), p)
	defer f.Close()
	// Every name first, then the work: removing entries while getdents
	// is still reading the folder can skip some.
	names, err := f.Readdirnames(-1)
	if err != nil && !errors.Is(err, io.EOF) {
		return beneath.Explain(err)
	}
	for _, name := range names {
		if err := w.ctx.Err(); err != nil {
			return err
		}
		full := path.Join(p, name)
		if w.skip != nil && w.skip(full) {
			continue
		}
		w.seen++
		if w.limit > 0 && w.seen > w.limit {
			return errWalkLimit
		}
		raw, err := beneath.LstatAt(fd, name)
		if err != nil {
			continue // removed meanwhile
		}
		st := toStat(&raw)
		descend, err := w.visit(fd, full, name, st)
		if err != nil {
			return err
		}
		if !st.isDir || !descend || st.dev != w.dev {
			continue
		}
		child, err := beneath.OpenBeneath(fd, name, syscall.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW)
		if errors.Is(err, beneath.ErrDenied) {
			w.denied++
			continue
		}
		if err != nil {
			continue
		}
		err = w.walk(child, full)
		_ = syscall.Close(child)
		if err != nil {
			return err
		}
		if w.leave != nil {
			if err := w.leave(fd, full, name); err != nil {
				return err
			}
		}
	}
	return nil
}

// openTree opens the folder p (as the thread's identity) to walk it.
func openTree(p string) (int, fileStat, error) {
	fd, err := beneath.OpenAbs(p, syscall.O_RDONLY|syscall.O_DIRECTORY)
	if err != nil {
		return -1, fileStat{}, err
	}
	st, err := fstatFD(fd)
	if err != nil {
		_ = syscall.Close(fd)
		return -1, fileStat{}, err
	}
	return fd, st, nil
}
