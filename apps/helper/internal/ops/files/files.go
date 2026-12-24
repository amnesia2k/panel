// Package files implements files.list and files.read: browsing an app's
// folder read-only from the Apps page. Only folders the Apps page shows can
// be opened, every read stays inside the folder (package beneath), and a
// file that likely holds secrets needs the password again. Writing comes
// later.
package files

import (
	"bytes"
	"context"
	"errors"
	"path"
	"strings"
	"time"

	"panel/helper/internal/beneath"
	"panel/helper/internal/protocol"
	"panel/helper/internal/recipes"
	"panel/helper/internal/rpc"
)

// Service reads app folders.
type Service struct {
	Probe recipes.Prober
	Now   func() time.Time
}

// Register adds the files.* methods.
func (s *Service) Register(srv *rpc.Server) {
	rpc.Register(srv, protocol.MethodFilesList, s.List)
	rpc.Register(srv, protocol.MethodFilesRead, s.Read)
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

// Limits that keep an answer to something a browser shows at once.
const (
	// maxEntries per folder: node_modules can hold tens of thousands.
	maxEntries = 5000
	// maxRead is how much of one file is sent: source files are far
	// smaller; a log or a bundle is cut.
	maxRead = 1 << 20
	// binarySniff is how much of a file is checked for NUL bytes, as git
	// does to call a file binary.
	binarySniff = 8000
)

// List names what one folder inside the app's folder holds.
func (s *Service) List(ctx context.Context, _ rpc.Caller, p protocol.FilesListParams) (protocol.FilesListResult, error) {
	out := protocol.FilesListResult{Dir: p.Dir, Path: p.Path, Entries: []protocol.FileEntry{}}
	root, err := s.open(ctx, p.Dir, p.Path)
	if err != nil {
		return out, err
	}
	defer root.Close()
	if info, err := s.Probe.DirInfo(ctx, p.Dir); err == nil {
		out.Owner = info.Owner
	}
	entries, truncated, err := root.List(p.Path, maxEntries)
	if err != nil {
		return out, readError(err)
	}
	out.Truncated = truncated
	for _, e := range entries {
		out.Entries = append(out.Entries, protocol.FileEntry{Name: e.Name, Kind: protocol.FileEntryKind(e.Kind),
			Size: int(e.Size), Modified: e.Modified, Secret: IsSecret(path.Join(p.Path, e.Name))})
	}
	return out, nil
}

// Read returns a text file's content, or says it is binary.
func (s *Service) Read(ctx context.Context, c rpc.Caller, p protocol.FilesReadParams) (protocol.FilesReadResult, error) {
	out := protocol.FilesReadResult{Path: p.Path}
	if p.Path == "" {
		return out, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "Pick a file to read.")
	}
	// Secrets need a password typed in the last few minutes, like the .env
	// editor: an open session alone shouldn't show them.
	if IsSecret(p.Path) && s.now().Sub(c.LastAuthAt) > rpc.ReauthWindow {
		return out, rpc.Errorf(protocol.RpcErrorCodeReauthRequired, "%s may hold passwords or keys. Confirm your password to read it.", path.Base(p.Path))
	}
	root, err := s.open(ctx, p.Dir, p.Path)
	if err != nil {
		return out, err
	}
	defer root.Close()
	data, size, err := root.Read(p.Path, maxRead)
	if errors.Is(err, beneath.ErrIsFolder) {
		// A link to a folder: the page lists it instead.
		out.Folder = true
		return out, nil
	}
	if err != nil {
		return out, readError(err)
	}
	out.Size = int(size)
	out.Truncated = size > int64(len(data))
	if bytes.IndexByte(data[:min(len(data), binarySniff)], 0) >= 0 {
		out.Binary = true
		return out, nil
	}
	out.Content = strings.ToValidUTF8(string(data), "\uFFFD")
	return out, nil
}

// open checks the folder may be browsed and the path is a clean one in it.
func (s *Service) open(ctx context.Context, dir, rel string) (*beneath.Root, error) {
	if !beneath.ValidRelPath(rel) {
		return nil, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "That isn't a path inside the folder.")
	}
	ok, err := recipes.BrowsableDir(ctx, s.Probe, dir)
	if err != nil {
		return nil, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't check the folder: %v", err)
	}
	if !ok {
		return nil, rpc.Errorf(protocol.RpcErrorCodeForbidden, "%s isn't an app folder the panel shows. Folders in /var/www and /srv, and folders apps run from, can be browsed.", dir)
	}
	root, err := beneath.Open(dir)
	if err != nil {
		return nil, readError(err)
	}
	return root, nil
}

func readError(err error) error {
	switch {
	case errors.Is(err, beneath.ErrNotFound):
		return rpc.Errorf(protocol.RpcErrorCodeNotFound, "There is no such file or folder (it may have been moved or deleted).")
	case errors.Is(err, beneath.ErrOutside):
		return rpc.Errorf(protocol.RpcErrorCodeForbidden, "That link points outside the app's folder, so the panel won't follow it.")
	case errors.Is(err, beneath.ErrNotFolder):
		return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "That is a file, not a folder.")
	case errors.Is(err, beneath.ErrNotFile):
		return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "That isn't a regular file, so it can't be shown.")
	case errors.Is(err, beneath.ErrUnsupported):
		return rpc.Errorf(protocol.RpcErrorCodeConflict, "Browsing files needs Linux 5.6 or newer.")
	}
	return rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't read it: %v", err)
}

// secretNames are files that hold passwords, tokens or keys by convention.
var secretNames = map[string]bool{
	".env": true, ".npmrc": true, ".pgpass": true, ".netrc": true, ".git-credentials": true, ".pypirc": true,
	"credentials.json": true, "auth.json": true, "id_rsa": true, "id_ecdsa": true, "id_ed25519": true, "id_dsa": true,
}

// secretSuffixes are key and certificate store extensions.
var secretSuffixes = []string{".pem", ".key", ".p12", ".pfx", ".jks", ".keystore"}

// envTemplates are .env files meant to be committed, without real values.
var envTemplates = []string{".example", ".sample", ".template", ".dist", ".defaults"}

// IsSecret reports whether a file likely holds passwords or keys. Git's
// config counts: an HTTPS remote can carry a token.
func IsSecret(rel string) bool {
	base := path.Base(rel)
	if rel == ".git/config" || strings.HasSuffix(rel, "/.git/config") || secretNames[base] {
		return true
	}
	if strings.HasPrefix(base, ".env.") {
		for _, t := range envTemplates {
			if strings.HasSuffix(base, t) {
				return false
			}
		}
		return true
	}
	for _, suf := range secretSuffixes {
		if strings.HasSuffix(base, suf) {
			return true
		}
	}
	return false
}
