//go:build linux

package explorer

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"sort"
	"syscall"
	"time"

	"panel/helper/internal/beneath"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// notOnDisk are pseudo file systems: du has nothing to count in them.
var notOnDisk = []string{"/proc", "/sys", "/dev", "/run"}

// Sizes starts du -sh * for a folder: each entry's size on disk, biggest
// first, as a job (it can take minutes on a big disk) that can be stopped.
// Each folder is counted on its own file system, and a file with several
// hard links once.
func (s *Service) Sizes(_ context.Context, c rpc.Caller, p protocol.FilesPathParams) (protocol.FilesJobStarted, error) {
	if err := checkPath(p.Path); err != nil {
		return protocol.FilesJobStarted{}, err
	}
	a, err := s.actor(c, p.Mode)
	if err != nil {
		return protocol.FilesJobStarted{}, err
	}
	if s.locked(p.Path) {
		return protocol.FilesJobStarted{}, fsError(errLocked, p.Path)
	}
	if err := beneath.As(a.cred, func() error {
		fd, _, err := openTree(p.Path)
		if err == nil {
			_ = syscall.Close(fd)
		}
		return err
	}); err != nil {
		return protocol.FilesJobStarted{}, fsError(err, p.Path)
	}
	j, err := s.jobs.start(c.User, protocol.FilesJobResultKindSizes, sizesTimeLimit, func(ctx context.Context, j *fileJob) (string, error) {
		return s.sizes(ctx, j, a, p.Path)
	})
	if err != nil {
		return protocol.FilesJobStarted{}, err
	}
	return protocol.FilesJobStarted{JobID: j.id}, nil
}

func (s *Service) sizes(ctx context.Context, j *fileJob, a actor, dir string) (string, error) {
	denied := 0
	err := beneath.As(a.cred, func() error {
		fd, _, err := openTree(dir)
		if err != nil {
			return err
		}
		defer syscall.Close(fd)
		real, _ := beneath.RealPath(fd)
		f := os.NewFile(uintptr(fd), dir)
		names, err := f.Readdirnames(maxNames)
		if err != nil && !errors.Is(err, io.EOF) {
			return beneath.Explain(err)
		}
		j.total.Store(int64(len(names)))
		seen := map[[2]uint64]bool{}
		for _, name := range names {
			full := path.Join(real, name)
			if s.locked(full) || pseudo(full) {
				j.done.Add(1)
				continue
			}
			raw, err := beneath.LstatAt(fd, name)
			if err != nil {
				continue
			}
			st := toStat(&raw)
			size := onDisk(st, seen)
			if st.isDir {
				w := &walker{ctx: ctx, dev: st.dev, skip: s.locked, visit: func(_ int, _, _ string, st fileStat) (bool, error) {
					n := onDisk(st, seen)
					size += n
					j.bytes.Add(n)
					return true, nil
				}}
				if child, err := beneath.OpenBeneath(fd, name, syscall.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW); err == nil {
					err = w.walk(child, full)
					_ = syscall.Close(child)
					denied += w.denied
					if err != nil {
						s.setSizes(j, name, st.kind(), size)
						return err
					}
				} else {
					denied++
				}
			}
			j.bytes.Add(onDisk(st, map[[2]uint64]bool{}))
			s.setSizes(j, name, st.kind(), size)
			j.done.Add(1)
		}
		return nil
	})
	if errors.Is(err, context.DeadlineExceeded) {
		return "Stopped after 10 minutes; the sizes so far are shown.", nil
	}
	if err != nil {
		return "", err
	}
	msg := "Done."
	if denied > 0 {
		msg = fmt.Sprintf("Done. %d folders couldn't be opened as %s, so their sizes are missing (View as root counts them).", denied, a.name)
	}
	return msg, nil
}

// onDisk is a file's size as du counts it: blocks used, hard links once.
func onDisk(st fileStat, seen map[[2]uint64]bool) int64 {
	if !st.isDir && st.nlink > 1 {
		key := [2]uint64{st.dev, st.ino}
		if seen[key] {
			return 0
		}
		seen[key] = true
	}
	return st.blocks * 512
}

func pseudo(p string) bool {
	for _, d := range notOnDisk {
		if under(p, d) {
			return true
		}
	}
	return false
}

func (s *Service) setSizes(j *fileJob, name string, kind protocol.FilesKind, size int64) {
	j.mu.Lock()
	defer j.mu.Unlock()
	j.sizes = append(j.sizes, protocol.FilesSize{Name: name, Kind: kind, Size: int(size)})
	sortSizes(j.sizes)
}

// Limits for a preview's count.
const (
	previewEntries  = 100_000
	previewDeadline = 10 * time.Second
	previewLargest  = 5
)

// Preview counts what a delete or chmod -R would touch: files, folders,
// total size and the largest files, so the page can show it first.
func (s *Service) Preview(ctx context.Context, c rpc.Caller, p protocol.FilesPathParams) (protocol.FilesPreviewResult, error) {
	out := protocol.FilesPreviewResult{Largest: []protocol.FilesPreviewResultLargestElem{}}
	if err := checkPath(p.Path); err != nil {
		return out, err
	}
	a, err := s.actor(c, p.Mode)
	if err != nil {
		return out, err
	}
	if s.locked(p.Path) {
		return out, fsError(errLocked, p.Path)
	}
	out.Protected = protectedReason(p.Path)
	if s.panelOwn(p.Path) {
		out.Protected = "Panel's own files"
	}
	ctx, cancel := context.WithTimeout(ctx, previewDeadline)
	defer cancel()
	err = beneath.As(a.cred, func() error {
		st, err := lstatPath(p.Path)
		if err != nil {
			return err
		}
		out.Kind = st.kind()
		if !st.isDir {
			out.Files, out.Bytes = 1, int(st.size)
			out.Backup = st.isRegular && st.size <= maxBackup
			return nil
		}
		fd, _, err := openTree(p.Path)
		if err != nil {
			return err
		}
		defer syscall.Close(fd)
		w := &walker{ctx: ctx, dev: st.dev, limit: previewEntries, visit: func(_ int, q, _ string, st fileStat) (bool, error) {
			if st.isDir {
				out.Folders++
				return true, nil
			}
			out.Files++
			out.Bytes += int(st.size)
			out.Largest = keepLargest(out.Largest, q, st.size)
			return true, nil
		}}
		return w.walk(fd, p.Path)
	})
	switch {
	case errors.Is(err, errWalkLimit), errors.Is(err, context.DeadlineExceeded):
		out.Truncated = true
	case err != nil:
		return out, fsError(err, p.Path)
	}
	out.Empty = out.Kind == protocol.FilesKindDir && out.Files == 0 && out.Folders == 0
	return out, nil
}

func keepLargest(list []protocol.FilesPreviewResultLargestElem, p string, size int64) []protocol.FilesPreviewResultLargestElem {
	if len(list) == previewLargest && int64(list[len(list)-1].Size) >= size {
		return list
	}
	list = append(list, protocol.FilesPreviewResultLargestElem{Path: p, Size: int(size)})
	sort.SliceStable(list, func(a, b int) bool { return list[a].Size > list[b].Size })
	if len(list) > previewLargest {
		list = list[:previewLargest]
	}
	return list
}

// removeTree deletes everything in the folder name (in parentfd) and then
// the folder, like rm -r --one-file-system, never following a link.
func removeTree(ctx context.Context, j *fileJob, parentfd int, name, p string) error {
	fd, err := beneath.OpenBeneath(parentfd, name, syscall.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW)
	if err != nil {
		return err
	}
	st, err := fstatFD(fd)
	if err != nil {
		_ = syscall.Close(fd)
		return err
	}
	w := &walker{ctx: ctx, dev: st.dev,
		visit: func(pfd int, _, name string, st fileStat) (bool, error) {
			if st.isDir {
				return true, nil
			}
			if err := beneath.UnlinkAt(pfd, name, false); err != nil {
				return false, err
			}
			j.done.Add(1)
			j.bytes.Add(st.size)
			return false, nil
		},
		leave: func(pfd int, _, name string) error {
			err := beneath.UnlinkAt(pfd, name, true)
			if err == nil {
				j.done.Add(1)
			}
			return err
		}}
	err = w.walk(fd, p)
	_ = syscall.Close(fd)
	if err != nil {
		return err
	}
	if err := beneath.UnlinkAt(parentfd, name, true); err != nil {
		if errors.Is(err, beneath.ErrNotEmpty) {
			return rpc.Errorf(protocol.RpcErrorCodeConflict, "Everything that could be deleted was, but %s still holds a folder on another file system (a mount), which is never deleted from here.", p)
		}
		return err
	}
	j.done.Add(1)
	return nil
}

// chmodTree sets perm on everything under the open folder fd (chmod -R);
// links are skipped, as chmod -R skips them.
func chmodTree(ctx context.Context, j *fileJob, fd int, p string, perm uint32, dev uint64) error {
	w := &walker{ctx: ctx, dev: dev, visit: func(pfd int, _, name string, st fileStat) (bool, error) {
		if st.isLink {
			return false, nil
		}
		h, err := beneath.OpenBeneath(pfd, name, beneath.OPath|syscall.O_NOFOLLOW)
		if err != nil {
			return false, err
		}
		err = beneath.ChmodFD(h, perm)
		_ = syscall.Close(h)
		if err != nil {
			return false, err
		}
		j.done.Add(1)
		return true, nil
	}}
	return w.walk(fd, p)
}

// chownTree sets the owner of everything under the open folder fd
// (chown -R, links themselves rather than their targets).
func chownTree(ctx context.Context, j *fileJob, fd int, p string, uid, gid uint32, dev uint64) error {
	w := &walker{ctx: ctx, dev: dev, visit: func(pfd int, _, name string, _ fileStat) (bool, error) {
		if err := beneath.LchownAt(pfd, name, uid, gid); err != nil {
			return false, err
		}
		j.done.Add(1)
		return true, nil
	}}
	return w.walk(fd, p)
}

// copyBuffer is how much is copied between progress updates.
const copyBuffer = 1 << 20

// copyEntry copies name (in srcfd) to dstName (in dstfd), recursively for
// a folder, never over anything already there: cp -r keeping the mode,
// owned by whoever makes the copy. Links are copied as links; devices,
// FIFOs and sockets are skipped.
func (s *Service) copyEntry(ctx context.Context, j *fileJob, srcfd int, name, srcPath string, dstfd int, dstName string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if s.locked(srcPath) {
		return nil
	}
	raw, err := beneath.LstatAt(srcfd, name)
	if err != nil {
		return err
	}
	st := toStat(&raw)
	switch {
	case st.isLink:
		target, err := beneath.ReadlinkAt(srcfd, name)
		if err != nil {
			return err
		}
		err = beneath.SymlinkAt(target, dstfd, dstName)
		j.done.Add(1)
		return err
	case st.isRegular:
		return copyFile(ctx, j, srcfd, name, dstfd, dstName, st.permission)
	case st.isDir:
		return s.copyDir(ctx, j, srcfd, name, srcPath, dstfd, dstName, st.permission)
	}
	return nil
}

func (s *Service) copyDir(ctx context.Context, j *fileJob, srcfd int, name, srcPath string, dstfd int, dstName string, perm uint32) error {
	if err := beneath.MkdirAt(dstfd, dstName); err != nil {
		return err
	}
	from, err := beneath.OpenBeneath(srcfd, name, syscall.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW)
	if err != nil {
		return err
	}
	defer syscall.Close(from)
	to, err := beneath.OpenBeneath(dstfd, dstName, syscall.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW)
	if err != nil {
		return err
	}
	defer syscall.Close(to)
	dup, err := syscall.Dup(from)
	if err != nil {
		return beneath.Explain(err)
	}
	f := os.NewFile(uintptr(dup), srcPath)
	names, err := f.Readdirnames(-1)
	_ = f.Close()
	if err != nil && !errors.Is(err, io.EOF) {
		return beneath.Explain(err)
	}
	for _, n := range names {
		if err := s.copyEntry(ctx, j, from, n, path.Join(srcPath, n), to, n); err != nil {
			return err
		}
	}
	j.done.Add(1)
	return beneath.ChmodFD(to, perm&0o1777)
}

func copyFile(ctx context.Context, j *fileJob, srcfd int, name string, dstfd int, dstName string, perm uint32) error {
	in, err := beneath.OpenBeneath(srcfd, name, syscall.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK)
	if err != nil {
		return err
	}
	src := os.NewFile(uintptr(in), name)
	defer src.Close()
	out, err := beneath.OpenBeneath(dstfd, dstName, syscall.O_WRONLY|syscall.O_CREAT|syscall.O_EXCL|syscall.O_NOFOLLOW)
	if err != nil {
		if errors.Is(err, syscall.EEXIST) {
			return beneath.ErrExists
		}
		return err
	}
	dst := os.NewFile(uintptr(out), dstName)
	defer dst.Close()
	if err := copyWithProgress(ctx, j, dst, src); err != nil {
		return err
	}
	j.done.Add(1)
	// cp keeps the mode; setuid and setgid bits stay behind, as cp drops
	// them for a copy not made by root.
	return beneath.Explain(dst.Chmod(os.FileMode(perm & 0o777)))
}

func copyWithProgress(ctx context.Context, j *fileJob, dst io.Writer, src io.Reader) error {
	buf := make([]byte, copyBuffer)
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		n, err := src.Read(buf)
		if n > 0 {
			if _, werr := dst.Write(buf[:n]); werr != nil {
				return beneath.Explain(werr)
			}
			j.bytes.Add(int64(n))
		}
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return beneath.Explain(err)
		}
	}
}
