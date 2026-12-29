//go:build linux

package explorer

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"
	"syscall"

	"panel/helper/internal/beneath"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// Archives are made and unpacked with Go's standard library, never a
// shell or the tar binary: no option an entry name could smuggle in, and
// every name checked before it is written.

// archiveSink is one archive being written.
type archiveSink interface {
	dir(rel string, st fileStat) error
	file(rel string, st fileStat, r io.Reader) error
	link(rel, target string, st fileStat) error
	close() error
}

type tarSink struct {
	gz *gzip.Writer
	tw *tar.Writer
}

func (t *tarSink) header(rel string, st fileStat, typ byte) *tar.Header {
	return &tar.Header{Name: rel, Mode: int64(st.permission), Uid: int(st.uid), Gid: int(st.gid), ModTime: st.mtime, Typeflag: typ, Format: tar.FormatPAX}
}

func (t *tarSink) dir(rel string, st fileStat) error {
	return t.tw.WriteHeader(t.header(rel+"/", st, tar.TypeDir))
}

func (t *tarSink) file(rel string, st fileStat, r io.Reader) error {
	h := t.header(rel, st, tar.TypeReg)
	h.Size = st.size
	if err := t.tw.WriteHeader(h); err != nil {
		return err
	}
	n, err := io.CopyN(t.tw, r, st.size)
	if errors.Is(err, io.EOF) {
		// The file shrank while it was read: pad it, so the archive holds
		// together, rather than fail the whole download.
		_, err = io.CopyN(t.tw, zeros{}, st.size-n)
	}
	return err
}

func (t *tarSink) link(rel, target string, st fileStat) error {
	h := t.header(rel, st, tar.TypeSymlink)
	h.Linkname = target
	return t.tw.WriteHeader(h)
}

func (t *tarSink) close() error {
	if err := t.tw.Close(); err != nil {
		return err
	}
	return t.gz.Close()
}

type zeros struct{}

func (zeros) Read(p []byte) (int, error) {
	clear(p)
	return len(p), nil
}

type zipSink struct{ zw *zip.Writer }

func (z *zipSink) dir(rel string, st fileStat) error {
	h := &zip.FileHeader{Name: rel + "/", Modified: st.mtime}
	h.SetMode(os.ModeDir | os.FileMode(st.permission&0o777))
	_, err := z.zw.CreateHeader(h)
	return err
}

func (z *zipSink) file(rel string, st fileStat, r io.Reader) error {
	h := &zip.FileHeader{Name: rel, Modified: st.mtime, Method: zip.Deflate}
	h.SetMode(os.FileMode(st.permission & 0o777))
	w, err := z.zw.CreateHeader(h)
	if err != nil {
		return err
	}
	_, err = io.CopyN(w, r, st.size)
	if errors.Is(err, io.EOF) {
		err = nil
	}
	return err
}

func (z *zipSink) link(rel, target string, st fileStat) error {
	h := &zip.FileHeader{Name: rel, Modified: st.mtime}
	h.SetMode(os.ModeSymlink | 0o777)
	w, err := z.zw.CreateHeader(h)
	if err != nil {
		return err
	}
	_, err = io.WriteString(w, target)
	return err
}

func (z *zipSink) close() error { return z.zw.Close() }

func newSink(format string, w io.Writer) archiveSink {
	if format == "zip" {
		return &zipSink{zw: zip.NewWriter(w)}
	}
	gz := gzip.NewWriter(w)
	return &tarSink{gz: gz, tw: tar.NewWriter(gz)}
}

// writeArchive packs names (inside dir) into w as a, skipping Panel's
// secrets and special files, never following links.
func (s *Service) writeArchive(ctx context.Context, j *fileJob, a actor, dir string, names []string, format string, w io.Writer) error {
	sink := newSink(format, w)
	err := beneath.As(a.cred, func() error {
		fd, err := beneath.OpenAbs(dir, syscall.O_RDONLY|syscall.O_DIRECTORY)
		if err != nil {
			return err
		}
		defer syscall.Close(fd)
		real, _ := beneath.RealPath(fd)
		for _, n := range names {
			if err := s.pack(ctx, j, sink, fd, n, n, path.Join(real, n)); err != nil {
				return err
			}
		}
		return nil
	})
	if cerr := sink.close(); err == nil {
		err = cerr
	}
	return err
}

func (s *Service) pack(ctx context.Context, j *fileJob, sink archiveSink, parentfd int, name, rel, full string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if s.locked(full) {
		return nil
	}
	raw, err := beneath.LstatAt(parentfd, name)
	if err != nil {
		return nil
	}
	st := toStat(&raw)
	j.done.Add(1)
	switch {
	case st.isLink:
		target, err := beneath.ReadlinkAt(parentfd, name)
		if err != nil {
			return nil
		}
		return sink.link(rel, target, st)
	case st.isRegular:
		fd, err := beneath.OpenBeneath(parentfd, name, syscall.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK)
		if err != nil {
			return nil // not readable as this account: left out, as tar would warn
		}
		f := os.NewFile(uintptr(fd), name)
		defer f.Close()
		j.bytes.Add(st.size)
		return sink.file(rel, st, f)
	case st.isDir:
		if pseudo(full) {
			return nil
		}
		if err := sink.dir(rel, st); err != nil {
			return err
		}
		fd, err := beneath.OpenBeneath(parentfd, name, syscall.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW)
		if err != nil {
			return nil
		}
		defer syscall.Close(fd)
		dup, err := syscall.Dup(fd)
		if err != nil {
			return beneath.Explain(err)
		}
		f := os.NewFile(uintptr(dup), full)
		children, err := f.Readdirnames(-1)
		_ = f.Close()
		if err != nil && !errors.Is(err, io.EOF) {
			return nil
		}
		for _, c := range children {
			if err := s.pack(ctx, j, sink, fd, c, rel+"/"+c, full+"/"+c); err != nil {
				return err
			}
		}
	}
	return nil
}

// Compress packs names (inside dir) into a new .tar.gz or .zip in dir.
func (s *Service) Compress(ctx context.Context, c rpc.Caller, p protocol.FilesCompressParams) (protocol.FilesJobStarted, error) {
	if err := checkPath(p.Dir); err != nil {
		return protocol.FilesJobStarted{}, err
	}
	for _, n := range append([]string{p.Name}, p.Names...) {
		if strings.Contains(n, "/") || n == "." || n == ".." || n == "" {
			return protocol.FilesJobStarted{}, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%.80q isn't a name in the folder.", n)
		}
	}
	dest := path.Join(p.Dir, p.Name)
	w, err := s.writer(ctx, c, p.Mode, dest)
	if err != nil {
		return protocol.FilesJobStarted{}, err
	}
	if err := s.guardWrite(dest, "", ""); err != nil {
		return protocol.FilesJobStarted{}, err
	}
	j, err := s.jobs.start(c.User, protocol.FilesJobResultKindCompress, jobTimeLimit, func(ctx context.Context, j *fileJob) (string, error) {
		j.mu.Lock()
		j.path = dest
		j.mu.Unlock()
		err := s.compress(ctx, j, w, p, dest)
		s.record(c, "files.compress", fmt.Sprintf("%s from %d names in %s", dest, len(p.Names), p.Dir), err)
		return "Archive made.", err
	})
	if err != nil {
		return protocol.FilesJobStarted{}, err
	}
	return protocol.FilesJobStarted{JobID: j.id}, nil
}

func (s *Service) compress(ctx context.Context, j *fileJob, w actor, p protocol.FilesCompressParams, dest string) error {
	var out *os.File
	err := beneath.As(w.cred, func() error {
		dirfd, base, err := beneath.OpenParent(dest)
		if err != nil {
			return err
		}
		defer syscall.Close(dirfd)
		fd, err := beneath.OpenBeneath(dirfd, base, syscall.O_WRONLY|syscall.O_CREAT|syscall.O_EXCL|syscall.O_NOFOLLOW)
		if errors.Is(err, syscall.EEXIST) {
			return beneath.ErrExists
		}
		if err != nil {
			return err
		}
		out = os.NewFile(uintptr(fd), dest)
		return beneath.Explain(out.Chmod(0o644))
	})
	if err != nil {
		return fsError(err, dest)
	}
	err = s.writeArchive(ctx, j, w, p.Dir, p.Names, string(p.Format), out)
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		_ = beneath.As(w.cred, func() error {
			dirfd, base, err := beneath.OpenParent(dest)
			if err == nil {
				_ = beneath.UnlinkAt(dirfd, base, false)
				_ = syscall.Close(dirfd)
			}
			return nil
		})
	}
	return err
}

// Extract unpacks a .tar.gz, .tgz, .tar or .zip into dest as the account
// in use. Entries that would land outside dest (zip slip: "..", absolute
// names, links pointing out) are refused, nothing is written over a file
// already there, and it stops past 100,000 entries or the size limit.
func (s *Service) Extract(ctx context.Context, c rpc.Caller, p protocol.FilesExtractParams) (protocol.FilesJobStarted, error) {
	if err := checkPath(p.Path); err != nil {
		return protocol.FilesJobStarted{}, err
	}
	if err := checkPath(p.Dest); err != nil {
		return protocol.FilesJobStarted{}, err
	}
	format := archiveFormat(p.Path)
	if format == "" {
		return protocol.FilesJobStarted{}, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "Only .tar.gz, .tgz, .tar and .zip archives are unpacked here.")
	}
	w, err := s.writer(ctx, c, p.Mode, p.Dest)
	if err != nil {
		return protocol.FilesJobStarted{}, err
	}
	if err := s.guardWrite(p.Dest, "", ""); err != nil {
		return protocol.FilesJobStarted{}, err
	}
	if s.holdsProtected(p.Dest) {
		return protocol.FilesJobStarted{}, rpc.Errorf(protocol.RpcErrorCodeForbidden, "Archives aren't unpacked into protected system folders.")
	}
	limit := int64(maxExtractBytes)
	if free, err := freeBytes(nearestExisting(p.Dest)); err == nil {
		limit = min(limit, free-s.keepFree())
	}
	if limit <= 0 {
		return protocol.FilesJobStarted{}, rpc.Errorf(protocol.RpcErrorCodeConflict, "There isn't room to unpack anything there (Panel keeps %s free).", humanBytes(s.keepFree()))
	}
	j, err := s.jobs.start(c.User, protocol.FilesJobResultKindExtract, jobTimeLimit, func(ctx context.Context, j *fileJob) (string, error) {
		j.mu.Lock()
		j.path = p.Dest
		j.mu.Unlock()
		skipped := 0
		err := beneath.As(w.cred, func() error {
			var err error
			skipped, err = extract(ctx, j, p.Path, p.Dest, format, limit)
			return err
		})
		s.record(c, "files.extract", p.Path+" -> "+p.Dest, err)
		msg := "Unpacked."
		if skipped > 0 {
			msg = fmt.Sprintf("Unpacked. %d hard links or special files in it were left out.", skipped)
		}
		return msg, err
	})
	if err != nil {
		return protocol.FilesJobStarted{}, err
	}
	return protocol.FilesJobStarted{JobID: j.id}, nil
}

// errBomb stops an archive that unpacks to more than it may.
var errBomb = errors.New("too big")

// extract runs on the account's thread. It returns how many entries it
// left out (hard links, devices).
func extract(ctx context.Context, j *fileJob, archive, dest, format string, limit int64) (int, error) {
	f, _, _, err := openRegular(archive)
	if err != nil {
		return 0, fsError(err, archive)
	}
	defer f.Close()
	if err := mkdirAllAbs(dest); err != nil {
		return 0, fsError(err, dest)
	}
	destfd, err := beneath.OpenAbs(dest, syscall.O_RDONLY|syscall.O_DIRECTORY)
	if err != nil {
		return 0, fsError(err, dest)
	}
	defer syscall.Close(destfd)
	u := &unpacker{ctx: ctx, j: j, destfd: destfd, budget: limit}
	if format == "zip" {
		err = u.zip(f)
	} else {
		err = u.tar(f, format == "tar.gz")
	}
	switch {
	case errors.Is(err, errBomb):
		return u.skipped, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "Stopped: the archive unpacks to more than %s or %d entries (a zip bomb, or too big for the free space). What was unpacked so far stays.", humanBytes(limit), maxExtractEntries)
	case err != nil:
		return u.skipped, fsError(err, dest)
	}
	return u.skipped, nil
}

type unpacker struct {
	ctx     context.Context
	j       *fileJob
	destfd  int
	budget  int64
	entries int
	skipped int
}

func (u *unpacker) next(name string) (string, error) {
	if err := u.ctx.Err(); err != nil {
		return "", err
	}
	u.entries++
	if u.entries > maxExtractEntries {
		return "", errBomb
	}
	rel, ok := cleanEntryName(name)
	if ok {
		rel, ok = insideRoot(rel)
	}
	if !ok {
		return "", rpc.Errorf(protocol.RpcErrorCodeBadRequest, "The archive has an entry, %.80q, that would land outside the folder (zip slip), so it was stopped.", name)
	}
	u.j.done.Add(1)
	return rel, nil
}

// extractRoot stands in for the target folder in insideRoot's check.
const extractRoot = "/extract-root"

// insideRoot repeats cleanEntryName's check in the shape code scanners
// recognise for Zip Slip: cleaned, not absolute, no ".." part, and still
// under the target once joined to it. Every file is also opened beneath
// the target's handle, which refuses an escape on its own; this keeps the
// rule visible where entries are read.
func insideRoot(rel string) (string, bool) {
	clean := filepath.Clean(rel)
	if filepath.IsAbs(clean) || clean == ".." || strings.HasPrefix(clean, "../") {
		return "", false
	}
	for _, part := range strings.Split(clean, "/") {
		if part == ".." {
			return "", false
		}
	}
	joined := filepath.Join(extractRoot, clean)
	if !strings.HasPrefix(joined, extractRoot+"/") {
		return "", false
	}
	inside, err := filepath.Rel(extractRoot, joined)
	if err != nil || inside == ".." || strings.HasPrefix(inside, "../") {
		return "", false
	}
	return inside, true
}

func (u *unpacker) tar(r io.Reader, gz bool) error {
	if gz {
		z, err := gzip.NewReader(r)
		if err != nil {
			return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "That isn't a gzip file: %v", err)
		}
		defer z.Close()
		r = z
	}
	tr := tar.NewReader(r)
	for {
		h, err := tr.Next()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "The archive is damaged: %v", err)
		}
		rel, err := u.next(h.Name)
		if err != nil {
			return err
		}
		perm := uint32(h.Mode) & 0o777 // #nosec G115 -- masked to the permission bits.
		switch h.Typeflag {
		case tar.TypeDir:
			err = u.mkdir(rel)
		case tar.TypeReg:
			err = u.file(rel, perm, tr)
		case tar.TypeSymlink:
			err = u.symlink(rel, h.Linkname)
		default:
			u.skipped++
		}
		if err != nil {
			return err
		}
	}
}

func (u *unpacker) zip(f *os.File) error {
	info, err := f.Stat()
	if err != nil {
		return err
	}
	zr, err := zip.NewReader(f, info.Size())
	if err != nil {
		return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "That isn't a zip file: %v", err)
	}
	for _, zf := range zr.File {
		rel, err := u.next(zf.Name)
		if err != nil {
			return err
		}
		mode := zf.Mode()
		switch {
		case mode.IsDir():
			err = u.mkdir(rel)
		case mode&os.ModeSymlink != 0:
			err = u.zipLink(rel, zf)
		case mode.IsRegular():
			var rc io.ReadCloser
			if rc, err = zf.Open(); err == nil {
				err = u.file(rel, uint32(mode.Perm()), rc)
				_ = rc.Close()
			}
		default:
			u.skipped++
		}
		if err != nil {
			return err
		}
	}
	return nil
}

// maxLinkTarget is the longest link target read from a zip.
const maxLinkTarget = 4096

func (u *unpacker) zipLink(rel string, zf *zip.File) error {
	rc, err := zf.Open()
	if err != nil {
		return err
	}
	defer rc.Close()
	target, err := io.ReadAll(io.LimitReader(rc, maxLinkTarget))
	if err != nil {
		return err
	}
	return u.symlink(rel, string(target))
}

// parent opens (making it if needed) the folder rel lands in.
func (u *unpacker) parent(rel string) (int, string, error) {
	dir, base := path.Split(rel)
	dir = strings.TrimSuffix(dir, "/")
	if dir != "" {
		if err := u.mkdir(dir); err != nil {
			return -1, "", err
		}
	}
	fd, err := beneath.OpenBeneath(u.destfd, dir, syscall.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW)
	return fd, base, err
}

// mkdir makes rel and the folders above it, inside dest only.
func (u *unpacker) mkdir(rel string) error {
	parts := strings.Split(rel, "/")
	cur := ""
	for _, part := range parts {
		next := part
		if cur != "" {
			next = cur + "/" + part
		}
		fd, err := beneath.OpenBeneath(u.destfd, next, syscall.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW)
		if err == nil {
			_ = syscall.Close(fd)
			cur = next
			continue
		}
		if !errors.Is(err, beneath.ErrNotFound) {
			return err
		}
		pfd, err := beneath.OpenBeneath(u.destfd, cur, syscall.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW)
		if err != nil {
			return err
		}
		err = beneath.MkdirAt(pfd, part)
		_ = syscall.Close(pfd)
		if err != nil && !errors.Is(err, beneath.ErrExists) {
			return err
		}
		cur = next
	}
	return nil
}

func (u *unpacker) file(rel string, perm uint32, r io.Reader) error {
	pfd, base, err := u.parent(rel)
	if err != nil {
		return err
	}
	defer syscall.Close(pfd)
	fd, err := beneath.OpenBeneath(pfd, base, syscall.O_WRONLY|syscall.O_CREAT|syscall.O_EXCL|syscall.O_NOFOLLOW)
	if errors.Is(err, syscall.EEXIST) {
		return rpc.Errorf(protocol.RpcErrorCodeConflict, "%s is already there, and nothing is written over it. Unpack into an empty folder.", rel)
	}
	if err != nil {
		return err
	}
	out := os.NewFile(uintptr(fd), base)
	defer out.Close()
	// One byte past the budget tells a bomb from an archive that fits.
	n, err := io.Copy(out, io.LimitReader(r, u.budget+1))
	u.budget -= n
	u.j.bytes.Add(n)
	if err != nil {
		return beneath.Explain(err)
	}
	if u.budget < 0 {
		return errBomb
	}
	return beneath.Explain(out.Chmod(os.FileMode(perm)))
}

func (u *unpacker) symlink(rel, target string) error {
	if !safeLinkTarget(rel, target) {
		return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "The archive has a link, %.80q → %.80q, that points outside the folder, so it was stopped.", rel, target)
	}
	pfd, base, err := u.parent(rel)
	if err != nil {
		return err
	}
	defer syscall.Close(pfd)
	return beneath.SymlinkAt(target, pfd, base)
}
