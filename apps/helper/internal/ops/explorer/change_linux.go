//go:build linux

package explorer

import (
	"context"
	"errors"
	"fmt"
	"os/user"
	"path"
	"strconv"
	"strings"
	"syscall"
	"unicode/utf8"

	"panel/helper/internal/beneath"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// missing is the base version of a file that doesn't exist yet.
const missing = "missing"

// guardWrite applies the rules every change shares: Panel's secrets and
// files are refused, and a protected path needs its name typed.
func (s *Service) guardWrite(p, real, typed string) error {
	for _, q := range []string{p, real} {
		if q == "" {
			continue
		}
		if s.locked(q) {
			return fsError(errLocked, q)
		}
		if s.panelOwn(q) {
			return fsError(errPanelOwn, q)
		}
	}
	for _, q := range []string{p, real} {
		if why := protectedReason(q); why != "" && !confirmed(q, typed) {
			return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%s is protected (%s). Type its name, %s, to change it anyway; the recipes in Server setup are the safe way to change it.", q, why, path.Base(q))
		}
	}
	return nil
}

// Save writes a text file from the editor: refused when it changed since it
// was opened, the old version kept as a root-only backup, and an Nginx or
// SSH config file tested (nginx -t, sshd -t) with the old one put back if
// the test that passed before now fails.
func (s *Service) Save(ctx context.Context, c rpc.Caller, p protocol.FilesSaveParams) (out protocol.FilesSaveResult, err error) {
	defer func() { s.record(c, "files.save", p.Path, err) }()
	if err := checkPath(p.Path); err != nil {
		return out, err
	}
	if !utf8.ValidString(p.Content) || strings.ContainsRune(p.Content, 0) || len(p.Content) > maxRead {
		return out, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "The editor saves text files up to 1 MB.")
	}
	w, err := s.writer(ctx, c, p.Mode, p.Path)
	if err != nil {
		return out, err
	}
	var current []byte
	exists := false
	real := p.Path
	err = beneath.As(w.cred, func() error {
		f, _, r, err := openRegular(p.Path)
		if errors.Is(err, beneath.ErrNotFound) {
			if parent, perr := realPathOf(path.Dir(p.Path)); perr == nil {
				real = path.Join(parent, path.Base(p.Path))
			}
			return nil
		}
		if err != nil {
			return err
		}
		defer f.Close()
		real, exists = r, true
		current, err = readUpTo(f, maxRead+1)
		return err
	})
	if err != nil {
		return out, fsError(err, p.Path)
	}
	if err := s.guardWrite(p.Path, real, p.Confirm); err != nil {
		return out, err
	}
	if s.isSecret(p.Path) || s.isSecret(real) {
		if err := s.needsPassword(c, path.Base(p.Path), "change"); err != nil {
			return out, err
		}
	}
	if len(current) > maxRead {
		return out, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%s is over 1 MB, too big for the editor.", p.Path)
	}
	base := missing
	if exists {
		base = digest(current)
	}
	if base != p.BaseSha256 {
		return out, rpc.Errorf(protocol.RpcErrorCodeConflict, "%s changed since you opened it (a deploy, SSH, or another tab). Copy your changes, reopen it, and apply them again.", p.Path)
	}
	out.Sha256 = digest([]byte(p.Content))
	if exists && string(current) == p.Content {
		return out, nil
	}
	if exists {
		if out.Backup, err = s.backup(real, current); err != nil {
			return out, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't back up %s, so it wasn't saved: %v", p.Path, err)
		}
	}
	check := checkFor(real)
	passedBefore := false
	if check != nil && s.Check != nil {
		_, cerr := s.Check(ctx, check)
		passedBefore = cerr == nil
	}
	if err := s.writeAs(w, real, []byte(p.Content)); err != nil {
		return protocol.FilesSaveResult{}, fsError(err, p.Path)
	}
	if check == nil || s.Check == nil {
		return out, nil
	}
	out.Check = checkName(check)
	output, cerr := s.Check(ctx, check)
	out.CheckOutput = output
	if cerr == nil || !passedBefore {
		// A config that was already failing is saved anyway: refusing would
		// stop the very fix it needs. The output says what's still wrong.
		return out, nil
	}
	restore := s.writeAs(w, real, current)
	if !exists {
		restore = beneath.As(w.cred, func() error {
			dirfd, base, err := beneath.OpenParent(real)
			if err != nil {
				return err
			}
			defer syscall.Close(dirfd)
			return beneath.UnlinkAt(dirfd, base, false)
		})
	}
	if restore != nil {
		return protocol.FilesSaveResult{}, rpc.Errorf(protocol.RpcErrorCodeInternal, "%s rejected the change, and putting the old file back failed (%v). The backup is %s. Output: %s", checkName(check), restore, out.Backup, lastLines(output))
	}
	return protocol.FilesSaveResult{}, rpc.Errorf(protocol.RpcErrorCodeConflict, "%s rejected the change, so the file was put back as it was. Output: %s", checkName(check), lastLines(output))
}

// lastLines keeps a test's last few lines for an error message.
func lastLines(s string) string {
	lines := strings.Split(strings.TrimSpace(s), "\n")
	if len(lines) > 6 {
		lines = lines[len(lines)-6:]
	}
	return strings.Join(lines, " / ")
}

// writeAs replaces real's content as w (see beneath.WriteAt).
func (s *Service) writeAs(w actor, real string, data []byte) error {
	return beneath.As(w.cred, func() error {
		dirfd, base, err := beneath.OpenParent(real)
		if err != nil {
			return err
		}
		defer syscall.Close(dirfd)
		return beneath.WriteAt(dirfd, base, data, w.cred.UID, w.cred.GID)
	})
}

// Make creates an empty file or a folder (touch, mkdir), never over a name
// already there.
func (s *Service) Make(ctx context.Context, c rpc.Caller, p protocol.FilesMakeParams) (out protocol.FilesChangeResult, err error) {
	defer func() { s.record(c, "files.make", p.Path, err) }()
	if err := checkPath(p.Path); err != nil {
		return out, err
	}
	w, err := s.writer(ctx, c, p.Mode, p.Path)
	if err != nil {
		return out, err
	}
	if err := s.guardWrite(p.Path, "", p.Confirm); err != nil {
		return out, err
	}
	out.Path = p.Path
	err = beneath.As(w.cred, func() error {
		dirfd, base, err := beneath.OpenParent(p.Path)
		if err != nil {
			return err
		}
		defer syscall.Close(dirfd)
		if real, err := beneath.RealPath(dirfd); err == nil {
			if err := s.guardWrite(path.Join(real, base), "", p.Confirm); err != nil {
				return err
			}
		}
		if p.Kind == protocol.FilesMakeParamsKindDir {
			return beneath.MkdirAt(dirfd, base)
		}
		return beneath.NewFileAt(dirfd, base, nil)
	})
	if err != nil {
		return out, fsError(err, p.Path)
	}
	out.Changed = 1
	return out, nil
}

// moveActor is who a move or copy runs as: an app folder's owner when it
// lands in one (or leaves one), otherwise the caller.
func (s *Service) moveActor(ctx context.Context, c rpc.Caller, mode protocol.FilesMode, from, to string) (actor, error) {
	if s.appFolderOf(ctx, to) != "" {
		return s.writer(ctx, c, mode, to)
	}
	return s.writer(ctx, c, mode, from)
}

// checkMove applies the rules a move or copy shares.
func (s *Service) checkMove(c rpc.Caller, from, to, typed string, moving bool) error {
	if err := checkPath(from); err != nil {
		return err
	}
	if err := checkPath(to); err != nil {
		return err
	}
	if from == "/" || under(to, from) {
		return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "A folder can't go inside itself.")
	}
	if s.locked(from) {
		return fsError(errLocked, from)
	}
	if err := s.guardWrite(to, "", typed); err != nil {
		return err
	}
	if moving {
		if err := s.guardWrite(from, "", typed); err != nil {
			return err
		}
	}
	// Renaming .env to notes.txt would let it be read without the password.
	if s.isSecret(from) || s.isSecret(to) {
		return s.needsPassword(c, path.Base(from), "move")
	}
	return nil
}

// Move renames or moves (mv), never over something already there. Within
// one file system it is one rename; between file systems it becomes a
// copy-then-delete job.
func (s *Service) Move(ctx context.Context, c rpc.Caller, p protocol.FilesMoveParams) (out protocol.FilesChangeResult, err error) {
	defer func() { s.record(c, "files.move", p.From+" -> "+p.To, err) }()
	if err := s.checkMove(c, p.From, p.To, p.Confirm, true); err != nil {
		return out, err
	}
	w, err := s.moveActor(ctx, c, p.Mode, p.From, p.To)
	if err != nil {
		return out, err
	}
	out.Path = p.To
	crossFS := false
	err = beneath.As(w.cred, func() error {
		ffd, fbase, err := beneath.OpenParent(p.From)
		if err != nil {
			return err
		}
		defer syscall.Close(ffd)
		tfd, tbase, err := beneath.OpenParent(p.To)
		if err != nil {
			return err
		}
		defer syscall.Close(tfd)
		err = beneath.RenameAt(ffd, fbase, tfd, tbase)
		if errors.Is(err, syscall.EXDEV) {
			crossFS = true
			return nil
		}
		return err
	})
	if err != nil {
		return out, fsError(err, p.From)
	}
	if !crossFS {
		out.Changed = 1
		return out, nil
	}
	j, err := s.jobs.start(c.User, protocol.FilesJobResultKindMove, jobTimeLimit, func(ctx context.Context, j *fileJob) (string, error) {
		err := s.copyThen(ctx, j, w, p.From, p.To, true)
		s.record(c, "files.move", p.From+" -> "+p.To+" (copied between file systems)", err)
		return "Moved to another file system: copied, then the original deleted.", err
	})
	if err != nil {
		return out, err
	}
	out.JobID = j.id
	return out, nil
}

// Copy copies a file or folder (cp -r) as a job, never over something.
func (s *Service) Copy(ctx context.Context, c rpc.Caller, p protocol.FilesMoveParams) (out protocol.FilesChangeResult, err error) {
	defer func() { s.record(c, "files.copy", p.From+" -> "+p.To, err) }()
	if err := s.checkMove(c, p.From, p.To, p.Confirm, false); err != nil {
		return out, err
	}
	if pseudo(p.From) {
		return out, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "Files in /proc, /sys, /dev and /run aren't real files on disk, so they aren't copied.")
	}
	w, err := s.moveActor(ctx, c, p.Mode, p.From, p.To)
	if err != nil {
		return out, err
	}
	out.Path = p.To
	j, err := s.jobs.start(c.User, protocol.FilesJobResultKindCopy, jobTimeLimit, func(ctx context.Context, j *fileJob) (string, error) {
		err := s.copyThen(ctx, j, w, p.From, p.To, false)
		s.record(c, "files.copy", p.From+" -> "+p.To+" (finished)", err)
		return "Copied.", err
	})
	if err != nil {
		return out, err
	}
	out.JobID = j.id
	return out, nil
}

// copyThen copies from to to as w, then (for a move) deletes from.
func (s *Service) copyThen(ctx context.Context, j *fileJob, w actor, from, to string, remove bool) error {
	j.mu.Lock()
	j.path = to
	j.mu.Unlock()
	return beneath.As(w.cred, func() error {
		ffd, fbase, err := beneath.OpenParent(from)
		if err != nil {
			return err
		}
		defer syscall.Close(ffd)
		tfd, tbase, err := beneath.OpenParent(to)
		if err != nil {
			return err
		}
		defer syscall.Close(tfd)
		if err := s.copyEntry(ctx, j, ffd, fbase, from, tfd, tbase); err != nil {
			return err
		}
		if !remove {
			return nil
		}
		st, err := beneath.LstatAt(ffd, fbase)
		if err != nil {
			return beneath.Explain(err)
		}
		if toStat(&st).isDir {
			return removeTree(ctx, j, ffd, fbase, from)
		}
		return beneath.UnlinkAt(ffd, fbase, false)
	})
}

// Remove deletes a file (backed up first, up to 10 MB), a link, an empty
// folder, or (with its name typed) a folder and everything in it, as a
// job. Protected paths are never deleted recursively.
func (s *Service) Remove(ctx context.Context, c rpc.Caller, p protocol.FilesConfirmParams) (out protocol.FilesChangeResult, err error) {
	defer func() { s.record(c, "files.remove", p.Path, err) }()
	if err := checkPath(p.Path); err != nil {
		return out, err
	}
	w, err := s.writer(ctx, c, p.Mode, p.Path)
	if err != nil {
		return out, err
	}
	if err := s.guardWrite(p.Path, "", p.Confirm); err != nil {
		return out, err
	}
	var st fileStat
	var data []byte
	err = beneath.As(w.cred, func() error {
		st, err = lstatPath(p.Path)
		if err != nil || !st.isRegular {
			return err
		}
		if st.size > maxBackup {
			return errTooBig
		}
		f, _, _, err := openRegular(p.Path)
		if err != nil {
			return err
		}
		defer f.Close()
		data, err = readUpTo(f, maxBackup+1)
		return err
	})
	if errors.Is(err, errTooBig) {
		return out, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%s is over %d MB, too big to keep a backup of, so it isn't deleted from here. In a terminal: rm %s", p.Path, maxBackup>>20, shellQuote(p.Path))
	}
	if err != nil {
		return out, fsError(err, p.Path)
	}
	if st.isDir {
		return s.removeFolder(c, w, p)
	}
	if st.isRegular {
		if out.Backup, err = s.backup(p.Path, data); err != nil {
			return out, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't back up %s, so it wasn't deleted: %v", p.Path, err)
		}
	}
	err = beneath.As(w.cred, func() error {
		dirfd, base, err := beneath.OpenParent(p.Path)
		if err != nil {
			return err
		}
		defer syscall.Close(dirfd)
		return beneath.UnlinkAt(dirfd, base, false)
	})
	if err != nil {
		return protocol.FilesChangeResult{}, fsError(err, p.Path)
	}
	out.Path, out.Changed = p.Path, 1
	return out, nil
}

func (s *Service) removeFolder(c rpc.Caller, w actor, p protocol.FilesConfirmParams) (out protocol.FilesChangeResult, err error) {
	out.Path = p.Path
	if why := protectedReason(p.Path); why != "" {
		return out, rpc.Errorf(protocol.RpcErrorCodeForbidden, "%s is protected (%s), and a protected folder is never deleted from here.", p.Path, why)
	}
	empty := false
	err = beneath.As(w.cred, func() error {
		dirfd, base, err := beneath.OpenParent(p.Path)
		if err != nil {
			return err
		}
		defer syscall.Close(dirfd)
		err = beneath.UnlinkAt(dirfd, base, true)
		empty = err == nil
		if errors.Is(err, beneath.ErrNotEmpty) {
			return nil
		}
		return err
	})
	if err != nil {
		return out, fsError(err, p.Path)
	}
	if empty {
		out.Changed = 1
		return out, nil
	}
	if !confirmed(p.Path, p.Confirm) {
		return out, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%s isn't empty. Type its name, %s, to delete it and everything in it.", p.Path, path.Base(p.Path))
	}
	if s.holdsProtected(p.Path) {
		return out, rpc.Errorf(protocol.RpcErrorCodeForbidden, "%s holds protected system or Panel folders, so it is never deleted from here.", p.Path)
	}
	j, err := s.jobs.start(c.User, protocol.FilesJobResultKindRemove, jobTimeLimit, func(ctx context.Context, j *fileJob) (string, error) {
		err := beneath.As(w.cred, func() error {
			dirfd, base, err := beneath.OpenParent(p.Path)
			if err != nil {
				return err
			}
			defer syscall.Close(dirfd)
			return removeTree(ctx, j, dirfd, base, p.Path)
		})
		s.record(c, "files.remove", p.Path+" (folder, finished)", err)
		return "Deleted.", err
	})
	if err != nil {
		return out, err
	}
	out.JobID = j.id
	return out, nil
}

// Chmod changes permissions (chmod 640 x), with -R as a job after the page
// showed how many entries it touches. Protected paths never get -R.
func (s *Service) Chmod(ctx context.Context, c rpc.Caller, p protocol.FilesChmodParams) (out protocol.FilesChangeResult, err error) {
	defer func() {
		s.record(c, "files.chmod", fmt.Sprintf("%o %s (recursive: %v)", p.Perm, p.Path, p.Recursive), err)
	}()
	if err := checkPath(p.Path); err != nil {
		return out, err
	}
	w, err := s.writer(ctx, c, p.Mode, p.Path)
	if err != nil {
		return out, err
	}
	if err := s.guardWrite(p.Path, "", p.Confirm); err != nil {
		return out, err
	}
	if p.Recursive && s.holdsProtected(p.Path) {
		return out, rpc.Errorf(protocol.RpcErrorCodeForbidden, "%s is or holds protected system or Panel folders, so chmod -R is never run on it from here.", p.Path)
	}
	perm := uint32(p.Perm) & 0o7777 // #nosec G115 -- the schema keeps perm within 0..4095.
	out.Path = p.Path
	var dev uint64
	isDir := false
	err = beneath.As(w.cred, func() error {
		fd, st, err := openPath(p.Path)
		if err != nil {
			return err
		}
		defer syscall.Close(fd)
		if real, err := beneath.RealPath(fd); err == nil {
			if err := s.guardWrite(real, "", p.Confirm); err != nil {
				return err
			}
		}
		dev, isDir = st.dev, st.isDir
		return beneath.ChmodFD(fd, perm)
	})
	if err != nil {
		return out, fsError(err, p.Path)
	}
	out.Changed = 1
	if !p.Recursive || !isDir {
		return out, nil
	}
	j, err := s.jobs.start(c.User, protocol.FilesJobResultKindChmod, jobTimeLimit, func(ctx context.Context, j *fileJob) (string, error) {
		j.done.Store(1)
		err := beneath.As(w.cred, func() error {
			fd, _, err := openTree(p.Path)
			if err != nil {
				return err
			}
			defer syscall.Close(fd)
			return chmodTree(ctx, j, fd, p.Path, perm, dev)
		})
		return fmt.Sprintf("chmod -R %o done.", perm), err
	})
	if err != nil {
		return out, err
	}
	out.JobID = j.id
	return out, nil
}

// Chown changes the owner and group (chown user:group x), as root only:
// the kernel lets nobody else give files away.
func (s *Service) Chown(ctx context.Context, c rpc.Caller, p protocol.FilesChownParams) (out protocol.FilesChangeResult, err error) {
	defer func() {
		s.record(c, "files.chown", fmt.Sprintf("%s:%s %s (recursive: %v)", p.Owner, p.Group, p.Path, p.Recursive), err)
	}()
	if err := checkPath(p.Path); err != nil {
		return out, err
	}
	a, err := s.actor(c, p.Mode)
	if err != nil {
		return out, err
	}
	if !a.root() {
		return out, rpc.Errorf(protocol.RpcErrorCodeForbidden, "Only root can change a file's owner (sudo chown). Switch on View as root to do it here.")
	}
	if err := s.guardWrite(p.Path, "", p.Confirm); err != nil {
		return out, err
	}
	if p.Recursive && s.holdsProtected(p.Path) {
		return out, rpc.Errorf(protocol.RpcErrorCodeForbidden, "%s is or holds protected system or Panel folders, so chown -R is never run on it from here.", p.Path)
	}
	uid, gid, err := lookupOwner(p.Owner, p.Group)
	if err != nil {
		return out, err
	}
	out.Path = p.Path
	fd, st, err := openPath(p.Path)
	if err != nil {
		return out, fsError(err, p.Path)
	}
	real, _ := beneath.RealPath(fd)
	if err := s.guardWrite(real, "", p.Confirm); err != nil {
		_ = syscall.Close(fd)
		return out, err
	}
	err = beneath.ChownFD(fd, uid, gid)
	_ = syscall.Close(fd)
	if err != nil {
		return out, fsError(err, p.Path)
	}
	out.Changed = 1
	if !p.Recursive || !st.isDir {
		return out, nil
	}
	j, err := s.jobs.start(c.User, protocol.FilesJobResultKindChown, jobTimeLimit, func(ctx context.Context, j *fileJob) (string, error) {
		j.done.Store(1)
		fd, _, err := openTree(p.Path)
		if err != nil {
			return "", err
		}
		defer syscall.Close(fd)
		return "chown -R done.", chownTree(ctx, j, fd, p.Path, uid, gid, st.dev)
	})
	if err != nil {
		return out, err
	}
	out.JobID = j.id
	return out, nil
}

func lookupOwner(owner, group string) (uint32, uint32, error) {
	u, err := user.Lookup(owner)
	if err != nil {
		return 0, 0, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "There is no account called %.64q.", owner)
	}
	g, err := user.LookupGroup(group)
	if err != nil {
		return 0, 0, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "There is no group called %.64q.", group)
	}
	uid, err1 := strconv.ParseUint(u.Uid, 10, 32)
	gid, err2 := strconv.ParseUint(g.Gid, 10, 32)
	if err1 != nil || err2 != nil {
		return 0, 0, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't read the ids of %s:%s.", owner, group)
	}
	return uint32(uid), uint32(gid), nil
}

// shellQuote quotes a path for a command shown to the person.
func shellQuote(p string) string {
	if p != "" && strings.Trim(p, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/._-") == "" {
		return p
	}
	return "'" + strings.ReplaceAll(p, "'", `'\''`) + "'"
}
