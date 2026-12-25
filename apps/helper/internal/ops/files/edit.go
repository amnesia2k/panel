package files

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"unicode/utf8"

	"panel/helper/internal/audit"
	"panel/helper/internal/beneath"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

const (
	// maxWrite is the largest file the editor saves: what files.read sends
	// whole, so a file is only ever saved after being opened in full.
	maxWrite = maxRead
	// maxBackup is the largest file deleted with a backup kept; bigger ones
	// are refused rather than lost.
	maxBackup = 10 << 20
	// maxBackups are kept per file, newest first.
	maxBackups = 10
	// missing is the base of a file that doesn't exist yet.
	missing = "missing"
)

func digest(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

// editablePath refuses changes inside .git: the panel edits a checkout's
// files, never git's own objects and refs, which a stray save would corrupt.
func editablePath(rel string) error {
	if rel == "" || !beneath.ValidRelPath(rel) {
		return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "That isn't a path inside the folder.")
	}
	for _, seg := range strings.Split(rel, "/") {
		if seg == ".git" {
			return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "The panel doesn't change files inside .git; use git itself for that.")
		}
	}
	return nil
}

// needsReauth asks for the password again before a file that likely holds
// secrets is written, as files.read does before showing it.
func (s *Service) needsReauth(c rpc.Caller, rel string) error {
	if IsSecret(rel) && s.now().Sub(c.LastAuthAt) > rpc.ReauthWindow {
		return rpc.Errorf(protocol.RpcErrorCodeReauthRequired, "%s may hold passwords or keys. Confirm your password to change it.", path.Base(rel))
	}
	return nil
}

// openForEdit checks the folder and path and finds who changes are made as.
func (s *Service) openForEdit(ctx context.Context, dir, rel string) (*beneath.Root, beneath.Cred, error) {
	if err := editablePath(rel); err != nil {
		return nil, beneath.Cred{}, err
	}
	root, err := s.open(ctx, dir, rel)
	if err != nil {
		return nil, beneath.Cred{}, err
	}
	cred, err := root.Owner()
	if err == nil && cred.UID == 0 {
		err = beneath.ErrRoot
	}
	if err != nil {
		_ = root.Close()
		return nil, beneath.Cred{}, readError(err)
	}
	return root, cred, nil
}

func (s *Service) record(c rpc.Caller, action, dir, detail string, err error) {
	if s.Audit == nil {
		return
	}
	e := audit.Event{Action: action, User: c.User, OK: err == nil, Detail: path.Join(dir, detail)}
	if err != nil {
		e.Detail += ": " + err.Error()
	}
	s.Audit(e)
}

// Write saves a text file as the folder's owner, refusing when it changed
// since it was opened, and keeps the previous version as a root-only backup.
func (s *Service) Write(ctx context.Context, c rpc.Caller, p protocol.FilesWriteParams) (out protocol.FilesWriteResult, err error) {
	defer func() { s.record(c, "files.write", p.Dir, p.Path, err) }()
	if err := s.needsReauth(c, p.Path); err != nil {
		return out, err
	}
	if len(p.Content) > maxWrite {
		return out, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "The file is over %d MB; the panel won't save it.", maxWrite>>20)
	}
	if !utf8.ValidString(p.Content) || strings.ContainsRune(p.Content, 0) {
		return out, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "The editor saves text files only.")
	}
	root, cred, err := s.openForEdit(ctx, p.Dir, p.Path)
	if err != nil {
		return out, err
	}
	defer root.Close()
	current, size, err := root.Read(p.Path, maxWrite+1)
	exists := err == nil
	switch {
	case errors.Is(err, beneath.ErrNotFound):
	case err != nil:
		return out, readError(err)
	case size > maxWrite:
		return out, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%s is over %d MB, too big for the editor.", p.Path, maxWrite>>20)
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
		backup, err := s.backup(p.Dir, p.Path, current)
		if err != nil {
			return out, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't back up %s, so it wasn't saved: %v", p.Path, err)
		}
		out.Backup = &backup
	}
	if err := root.WriteFile(p.Path, []byte(p.Content), cred); err != nil {
		return protocol.FilesWriteResult{}, readError(err)
	}
	return out, nil
}

// Create makes an empty file or folder as the folder's owner.
func (s *Service) Create(ctx context.Context, c rpc.Caller, p protocol.FilesCreateParams) (out protocol.FilesCreateResult, err error) {
	defer func() { s.record(c, "files.create", p.Dir, p.Path, err) }()
	root, cred, err := s.openForEdit(ctx, p.Dir, p.Path)
	if err != nil {
		return out, err
	}
	defer root.Close()
	out.Path = p.Path
	if p.Kind == protocol.FilesCreateParamsKindDir {
		if err := root.Mkdir(p.Path, cred); err != nil {
			return out, readError(err)
		}
		return out, nil
	}
	if err := root.CreateFile(p.Path, cred); err != nil {
		return out, readError(err)
	}
	sum := digest(nil)
	out.Sha256 = &sum
	return out, nil
}

// Rename moves a file or folder inside the folder, never over something.
func (s *Service) Rename(ctx context.Context, c rpc.Caller, p protocol.FilesRenameParams) (out protocol.FilesRenameResult, err error) {
	defer func() { s.record(c, "files.rename", p.Dir, p.From+" -> "+p.To, err) }()
	// Renaming .env to notes.txt would let it be read without the password.
	for _, name := range []string{p.From, p.To} {
		if err := s.needsReauth(c, name); err != nil {
			return out, err
		}
	}
	if err := editablePath(p.To); err != nil {
		return out, err
	}
	root, cred, err := s.openForEdit(ctx, p.Dir, p.From)
	if err != nil {
		return out, err
	}
	defer root.Close()
	if err := root.Rename(p.From, p.To, cred); err != nil {
		return out, readError(err)
	}
	out.Path = p.To
	return out, nil
}

// Delete removes a file (backed up first) or an empty folder.
func (s *Service) Delete(ctx context.Context, c rpc.Caller, p protocol.FilesDeleteParams) (out protocol.FilesDeleteResult, err error) {
	defer func() { s.record(c, "files.delete", p.Dir, p.Path, err) }()
	root, cred, err := s.openForEdit(ctx, p.Dir, p.Path)
	if err != nil {
		return out, err
	}
	defer root.Close()
	data, size, err := root.Read(p.Path, maxBackup+1)
	switch {
	case errors.Is(err, beneath.ErrIsFolder), errors.Is(err, beneath.ErrNotFile), errors.Is(err, beneath.ErrOutside), errors.Is(err, beneath.ErrNotFound):
		// A folder, a link (removed, not followed) or a special file:
		// nothing to back up. ErrNotFound covers a dangling link; Remove
		// reports a name that truly isn't there.
	case err != nil:
		return out, readError(err)
	case size > maxBackup:
		return out, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%s is over %d MB, too big to keep a backup of. Delete it over SSH if you're sure.", p.Path, maxBackup>>20)
	default:
		backup, err := s.backup(p.Dir, p.Path, data)
		if err != nil {
			return out, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't back up %s, so it wasn't deleted: %v", p.Path, err)
		}
		out.Backup = &backup
	}
	if err := root.Remove(p.Path, cred); err != nil {
		return protocol.FilesDeleteResult{}, readError(err)
	}
	out.Deleted = true
	return out, nil
}

// backupKey turns a path into one folder name, shortened when long so it
// stays under the 255-byte name limit.
func backupKey(p string) string {
	key := strings.ReplaceAll(strings.Trim(p, "/"), "/", "__")
	if len(key) > 200 {
		key = digest([]byte(p))[:16] + "-" + path.Base(p)
		if len(key) > 200 {
			key = key[:200]
		}
	}
	return key
}

// backup keeps content under <StateDir>/file-backups/<folder>/<file>,
// root-only, and prunes all but the newest maxBackups.
func (s *Service) backup(dir, rel string, content []byte) (string, error) {
	if s.StateDir == "" {
		return "", errors.New("no state directory")
	}
	folder := filepath.Join(s.StateDir, "file-backups", backupKey(dir), backupKey(rel))
	if err := os.MkdirAll(folder, 0o700); err != nil {
		return "", err
	}
	name := filepath.Join(folder, s.now().UTC().Format("20060102-150405.000"))
	if err := os.WriteFile(name, content, 0o600); err != nil {
		return "", err
	}
	entries, err := os.ReadDir(folder)
	if err != nil {
		return name, nil
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		names = append(names, e.Name())
	}
	sort.Strings(names)
	for len(names) > maxBackups {
		if err := os.Remove(filepath.Join(folder, names[0])); err != nil {
			return name, fmt.Errorf("pruning backups: %w", err)
		}
		names = names[1:]
	}
	return name, nil
}
