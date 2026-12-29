//go:build linux

package explorer

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"syscall"
	"time"

	"panel/helper/internal/beneath"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// Uploads are sent in 1 MiB chunks to a root-only staging folder, then
// moved into place as the account in use; downloads are read back in
// 512 KiB parts. Neither is ever held whole in the API's memory.
const (
	chunkSize    = 1 << 20
	downloadPart = 512 << 10
)

func (s *Service) stagingDir() string { return s.stateDir() + "/uploads" }

func (s *Service) stagingFile(name string) (*os.File, string, error) {
	dir := s.stagingDir()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, "", err
	}
	p := filepath.Join(dir, name)
	// #nosec G304 -- name is a random id made here, inside the helper's own folder.
	f, err := os.OpenFile(p, os.O_RDWR|os.O_CREATE|os.O_EXCL, 0o600)
	return f, p, err
}

// freeBytes is the space left for an unprivileged writer on p's file system.
func freeBytes(p string) (int64, error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(p, &st); err != nil {
		return 0, err
	}
	return int64(st.Bavail) * st.Bsize, nil // #nosec G115 -- block counts fit in int64.
}

// nearestExisting walks up from p to a folder that exists.
func nearestExisting(p string) string {
	for p != "/" {
		if _, err := lstatPath(p); err == nil {
			return p
		}
		p = path.Dir(p)
	}
	return "/"
}

func (s *Service) roomFor(size int64, places ...string) error {
	for _, p := range places {
		free, err := freeBytes(p)
		if err != nil {
			continue
		}
		if free-size < s.keepFree() {
			return rpc.Errorf(protocol.RpcErrorCodeConflict, "There isn't room: %s would leave less than %s free on the disk holding %s (Panel keeps that much free; it is [files] upload_keep_free_mb in /etc/panel/config.toml).", humanBytes(size), humanBytes(s.keepFree()), p)
		}
	}
	return nil
}

// UploadStart checks an upload can land where it's going and opens its
// staging file.
func (s *Service) UploadStart(ctx context.Context, c rpc.Caller, p protocol.FilesUploadStartParams) (protocol.FilesUploadStartResult, error) {
	var out protocol.FilesUploadStartResult
	if err := checkPath(p.Dir); err != nil {
		return out, err
	}
	if !beneath.ValidRelPath(p.Name) || p.Name == "" {
		return out, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%.80q isn't a file name (or a path inside the folder, for a folder upload).", p.Name)
	}
	dest := path.Join(p.Dir, p.Name)
	if int64(p.Size) > s.uploadMax() {
		return out, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%s is %s, over the upload limit of %s ([files] upload_max_mb in /etc/panel/config.toml). For big files, scp or rsync are better anyway.", p.Name, humanBytes(int64(p.Size)), humanBytes(s.uploadMax()))
	}
	w, err := s.writer(ctx, c, p.Mode, dest)
	if err != nil {
		return out, err
	}
	if s.locked(dest) || s.panelOwn(dest) {
		return out, fsError(errPanelOwn, dest)
	}
	if why := protectedReason(dest); why != "" {
		return out, rpc.Errorf(protocol.RpcErrorCodeForbidden, "%s is protected (%s), so nothing is uploaded there. Use the editor or the recipes instead.", dest, why)
	}
	err = beneath.As(w.cred, func() error {
		st, err := lstatPath(dest)
		if errors.Is(err, beneath.ErrNotFound) {
			return nil
		}
		if err != nil {
			return err
		}
		if st.isDir {
			return rpc.Errorf(protocol.RpcErrorCodeConflict, "A folder called %s is already there.", dest)
		}
		if !p.Replace {
			return rpc.Errorf(protocol.RpcErrorCodeConflict, "%s is already there. Replace it?", dest)
		}
		return nil
	})
	if err != nil {
		return out, fsError(err, dest)
	}
	if err := s.roomFor(int64(p.Size), s.stateDir(), nearestExisting(path.Dir(dest))); err != nil {
		return out, err
	}
	id := newID()
	f, _, err := s.stagingFile(id)
	if err != nil {
		return out, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't start the upload: %v", err)
	}
	s.mu.Lock()
	if s.uploads == nil {
		s.uploads = map[string]*upload{}
	}
	s.uploads[id] = &upload{id: id, user: c.User, dest: dest, w: w, replace: p.Replace, size: int64(p.Size), file: f, touched: s.now()}
	s.mu.Unlock()
	return protocol.FilesUploadStartResult{UploadID: id, ChunkSize: chunkSize}, nil
}

func (s *Service) findUpload(user, id string) (*upload, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	u, ok := s.uploads[id]
	if !ok || u.user != user {
		return nil, rpc.Errorf(protocol.RpcErrorCodeNotFound, "That upload is gone (unfinished uploads are cleaned up after an hour). Start it again.")
	}
	return u, nil
}

// UploadChunk adds the next part, in order.
func (s *Service) UploadChunk(_ context.Context, c rpc.Caller, p protocol.FilesUploadChunkParams) (protocol.FilesUploadChunkResult, error) {
	var out protocol.FilesUploadChunkResult
	u, err := s.findUpload(c.User, p.UploadID)
	if err != nil {
		return out, err
	}
	data, err := base64.StdEncoding.DecodeString(p.Data)
	if err != nil || len(data) > chunkSize {
		return out, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "That part isn't a base64 chunk of at most 1 MiB.")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if u.finished {
		return out, rpc.Errorf(protocol.RpcErrorCodeConflict, "That upload is already being moved into place.")
	}
	if p.Index != u.next {
		return out, rpc.Errorf(protocol.RpcErrorCodeConflict, "Expected part %d, got %d. Start the upload again.", u.next, p.Index)
	}
	if u.received+int64(len(data)) > u.size {
		return out, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "That is more than the %d bytes the upload said it would send.", u.size)
	}
	if _, err := u.file.Write(data); err != nil {
		return out, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't store that part: %v", err)
	}
	u.received += int64(len(data))
	u.next++
	u.touched = s.now()
	out.Received = int(u.received)
	return out, nil
}

// UploadFinish moves the staged file into place as the account in use,
// making any folders a folder upload needs, as a job.
func (s *Service) UploadFinish(_ context.Context, c rpc.Caller, p protocol.FilesUploadIDParams) (protocol.FilesJobStarted, error) {
	u, err := s.findUpload(c.User, p.UploadID)
	if err != nil {
		return protocol.FilesJobStarted{}, err
	}
	s.mu.Lock()
	if u.finished || u.received != u.size {
		s.mu.Unlock()
		return protocol.FilesJobStarted{}, rpc.Errorf(protocol.RpcErrorCodeConflict, "Only %d of %d bytes arrived. Start the upload again.", u.received, u.size)
	}
	u.finished = true
	s.mu.Unlock()
	j, err := s.jobs.start(c.User, protocol.FilesJobResultKindUpload, jobTimeLimit, func(ctx context.Context, j *fileJob) (string, error) {
		defer s.dropUpload(u.id)
		j.total.Store(u.size)
		j.mu.Lock()
		j.path = u.dest
		j.mu.Unlock()
		err := s.place(ctx, j, u)
		s.record(c, "files.upload", fmt.Sprintf("%s (%s)", u.dest, humanBytes(u.size)), err)
		return "Uploaded.", err
	})
	if err != nil {
		s.mu.Lock()
		u.finished = false
		s.mu.Unlock()
		return protocol.FilesJobStarted{}, err
	}
	return protocol.FilesJobStarted{JobID: j.id}, nil
}

// place copies the staged file next to its destination under a temporary
// name, then renames it over (when replacing) or into place.
func (s *Service) place(ctx context.Context, j *fileJob, u *upload) error {
	if _, err := u.file.Seek(0, io.SeekStart); err != nil {
		return err
	}
	return beneath.As(u.w.cred, func() error {
		if err := mkdirAllAbs(path.Dir(u.dest)); err != nil {
			return err
		}
		dirfd, base, err := beneath.OpenParent(u.dest)
		if err != nil {
			return err
		}
		defer syscall.Close(dirfd)
		tmp := ".panel-upload-" + u.id[:12]
		fd, err := beneath.OpenBeneath(dirfd, tmp, syscall.O_WRONLY|syscall.O_CREAT|syscall.O_EXCL|syscall.O_NOFOLLOW)
		if err != nil {
			return err
		}
		out := os.NewFile(uintptr(fd), tmp)
		err = copyWithProgress(ctx, j, out, u.file)
		if err == nil {
			err = beneath.Explain(out.Chmod(0o644))
		}
		if err == nil {
			err = beneath.Explain(out.Sync())
		}
		_ = out.Close()
		if err == nil {
			if u.replace {
				err = beneath.Explain(syscall.Renameat(dirfd, tmp, dirfd, base))
			} else {
				err = beneath.RenameAt(dirfd, tmp, dirfd, base)
			}
		}
		if err != nil {
			_ = beneath.UnlinkAt(dirfd, tmp, false)
		}
		return err
	})
}

// mkdirAllAbs makes p and the folders above it (mkdir -p) as the thread's
// identity, each one 0755.
func mkdirAllAbs(p string) error {
	if _, err := lstatPath(p); err == nil {
		return nil
	}
	parent := path.Dir(p)
	if parent != p {
		if err := mkdirAllAbs(parent); err != nil {
			return err
		}
	}
	dirfd, base, err := beneath.OpenParent(p)
	if err != nil {
		return err
	}
	defer syscall.Close(dirfd)
	if err := beneath.MkdirAt(dirfd, base); err != nil && !errors.Is(err, beneath.ErrExists) {
		return err
	}
	return nil
}

// UploadCancel drops an upload and its staged part.
func (s *Service) UploadCancel(_ context.Context, c rpc.Caller, p protocol.FilesUploadIDParams) (protocol.FilesJobCancelResult, error) {
	u, err := s.findUpload(c.User, p.UploadID)
	if err != nil {
		return protocol.FilesJobCancelResult{}, err
	}
	if u.finished {
		return protocol.FilesJobCancelResult{}, nil
	}
	s.dropUpload(u.id)
	return protocol.FilesJobCancelResult{Cancelled: true}, nil
}

func (s *Service) dropUpload(id string) {
	s.mu.Lock()
	u, ok := s.uploads[id]
	delete(s.uploads, id)
	s.mu.Unlock()
	if ok {
		_ = u.file.Close()
		_ = os.Remove(filepath.Join(s.stagingDir(), id))
	}
}

// DownloadStart opens a file to send, or starts writing a folder as a
// .tar.gz or .zip archive to send while it is written.
func (s *Service) DownloadStart(_ context.Context, c rpc.Caller, p protocol.FilesDownloadStartParams) (out protocol.FilesDownloadStartResult, err error) {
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
	if len(p.Names) > 0 && p.Format == protocol.FilesDownloadStartParamsFormatFile {
		return out, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "Several entries download as one archive: choose .tar.gz or .zip.")
	}
	for _, n := range p.Names {
		if !validName(n) {
			return out, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%.80q isn't a name in the folder.", n)
		}
	}
	d := &download{id: newID(), user: c.User, touched: s.now()}
	if p.Format == protocol.FilesDownloadStartParamsFormatFile {
		secret := false
		err = beneath.As(a.cred, func() error {
			f, st, real, err := openRegular(p.Path)
			if err != nil {
				return err
			}
			if s.locked(real) {
				_ = f.Close()
				return errLocked
			}
			if s.isSecret(p.Path) || s.isSecret(real) {
				secret = true
				if err := s.needsPassword(c, path.Base(p.Path), "download"); err != nil {
					_ = f.Close()
					return err
				}
			}
			d.file, d.size, d.name = f, st.size, path.Base(p.Path)
			return nil
		})
		if secret {
			s.record(c, "files.secretRead", p.Path+" (download)", err)
		}
		if err != nil {
			return out, fsError(err, p.Path)
		}
	} else {
		// A folder can hold .env files and keys anywhere inside it, so a
		// folder download asks for the password, and is audited.
		if err := s.needsPassword(c, path.Base(p.Path), "download"); err != nil {
			return out, err
		}
		if err := s.startArchiveDownload(c, a, p, d); err != nil {
			return out, err
		}
		detail := p.Path + " as ." + string(p.Format)
		if len(p.Names) > 0 {
			detail = fmt.Sprintf("%d names in %s as .%s", len(p.Names), p.Path, p.Format)
		}
		s.record(c, "files.download", detail, nil)
	}
	s.mu.Lock()
	if s.downloads == nil {
		s.downloads = map[string]*download{}
	}
	s.downloads[d.id] = d
	s.mu.Unlock()
	return protocol.FilesDownloadStartResult{DownloadID: d.id, Name: d.name, Size: int(d.size)}, nil
}

func (s *Service) startArchiveDownload(c rpc.Caller, a actor, p protocol.FilesDownloadStartParams, d *download) error {
	if err := beneath.As(a.cred, func() error {
		fd, st, err := openTree(p.Path)
		if err == nil {
			_ = syscall.Close(fd)
			if !st.isDir {
				return beneath.ErrNotFolder
			}
		}
		return err
	}); err != nil {
		return fsError(err, p.Path)
	}
	w, staging, err := s.stagingFile("dl-" + d.id)
	if err != nil {
		return rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't start the download: %v", err)
	}
	// #nosec G304 -- the staging file just made by the helper.
	r, err := os.Open(staging)
	if err != nil {
		_ = w.Close()
		return rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't start the download: %v", err)
	}
	name := path.Base(p.Path)
	if p.Path == "/" {
		name = "root"
	}
	format := string(p.Format)
	d.name, d.file, d.staging = name+"."+format, r, staging
	// The folder itself, or only the chosen entries in it (a multi-selection).
	dir, names := path.Dir(p.Path), []string{path.Base(p.Path)}
	if len(p.Names) > 0 {
		dir, names = p.Path, p.Names
	}
	j, err := s.jobs.start(c.User, protocol.FilesJobResultKindDownload, jobTimeLimit, func(ctx context.Context, j *fileJob) (string, error) {
		defer w.Close()
		err := s.writeArchive(ctx, j, a, dir, names, format, w)
		return "Archive written.", err
	})
	if err != nil {
		_ = w.Close()
		_ = r.Close()
		_ = os.Remove(staging)
		return err
	}
	d.job = j
	return nil
}

func (s *Service) findDownload(user, id string) (*download, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, ok := s.downloads[id]
	if !ok || d.user != user {
		return nil, rpc.Errorf(protocol.RpcErrorCodeNotFound, "That download is gone. Start it again.")
	}
	d.touched = s.now()
	return d, nil
}

// DownloadRead returns the next part from offset.
func (s *Service) DownloadRead(_ context.Context, c rpc.Caller, p protocol.FilesDownloadReadParams) (protocol.FilesDownloadReadResult, error) {
	var out protocol.FilesDownloadReadResult
	d, err := s.findDownload(c.User, p.DownloadID)
	if err != nil {
		return out, err
	}
	buf := make([]byte, downloadPart)
	if d.job == nil {
		// A file is sent as it was when the download started: the browser
		// was told its size, and a log that grows meanwhile would overrun it.
		buf = buf[:max(0, min(int64(downloadPart), d.size-int64(p.Offset)))]
	}
	n, rerr := d.file.ReadAt(buf, int64(p.Offset))
	if len(buf) == 0 {
		n, rerr = 0, io.EOF
	}
	if n > 0 {
		out.Data = base64.StdEncoding.EncodeToString(buf[:n])
		return out, nil
	}
	if rerr != nil && !errors.Is(rerr, io.EOF) {
		out.Error = rerr.Error()
		s.endDownload(d.id)
		return out, nil
	}
	if d.job != nil {
		r := d.job.result()
		switch r.State {
		case protocol.FilesJobResultStateRunning:
			return out, nil
		case protocol.FilesJobResultStateSucceeded:
			// Written in full: read again past what was there.
			if info, err := d.file.Stat(); err == nil && int64(p.Offset) < info.Size() {
				return out, nil
			}
		default:
			out.Error = r.Error
			if out.Error == "" {
				out.Error = "The archive was stopped."
			}
			s.endDownload(d.id)
			return out, nil
		}
	}
	out.Done = true
	s.endDownload(d.id)
	return out, nil
}

// DownloadEnd drops a download (a closed tab, or the end of one).
func (s *Service) DownloadEnd(_ context.Context, c rpc.Caller, p protocol.FilesDownloadEndParams) (protocol.FilesJobCancelResult, error) {
	d, err := s.findDownload(c.User, p.DownloadID)
	if err != nil {
		return protocol.FilesJobCancelResult{}, nil
	}
	s.endDownload(d.id)
	return protocol.FilesJobCancelResult{Cancelled: true}, nil
}

func (s *Service) endDownload(id string) {
	s.mu.Lock()
	d, ok := s.downloads[id]
	delete(s.downloads, id)
	s.mu.Unlock()
	if !ok {
		return
	}
	if d.job != nil {
		d.job.cancel()
	}
	_ = d.file.Close()
	if d.staging != "" {
		_ = os.Remove(d.staging)
	}
}

// CleanStaging drops uploads and downloads untouched for an hour, and any
// staged file older than that (left by a helper restart).
func (s *Service) CleanStaging() {
	now := s.now()
	var oldUploads, oldDownloads []string
	keep := map[string]bool{}
	s.mu.Lock()
	for id, u := range s.uploads {
		if now.Sub(u.touched) > stagingAge && !u.finished {
			oldUploads = append(oldUploads, id)
		} else {
			keep[id] = true
		}
	}
	for id, d := range s.downloads {
		if now.Sub(d.touched) > stagingAge {
			oldDownloads = append(oldDownloads, id)
		} else {
			keep["dl-"+id] = true
		}
	}
	s.mu.Unlock()
	for _, id := range oldUploads {
		s.dropUpload(id)
	}
	for _, id := range oldDownloads {
		s.endDownload(id)
	}
	cleanStaging(s.stagingDir(), now, keep)
	s.pruneRoot()
}

// Run cleans the staging folder every hour until ctx ends.
func (s *Service) Run(ctx context.Context) {
	s.CleanStaging()
	t := time.NewTicker(stagingAge)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			s.CleanStaging()
		}
	}
}

// humanBytes writes a size the way ls -h does.
func humanBytes(n int64) string {
	const unit = 1024
	if n < unit {
		return fmt.Sprintf("%d B", n)
	}
	div, exp := int64(unit), 0
	for m := n / unit; m >= unit; m /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%.1f %ciB", float64(n)/float64(div), "KMGTPE"[exp])
}
