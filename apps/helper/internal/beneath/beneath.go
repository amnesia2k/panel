// Package beneath reads and writes files inside one folder and never
// outside it, for browsing an app's folder as root and editing it as the
// folder's owner. Every lookup goes through openat2 with
// RESOLVE_BENEATH, so a link or ".." planted in the folder (by whoever owns
// it) can't lead root to /etc/shadow or another account's files: the
// kernel refuses any path that would leave the folder, at every step.
package beneath

import (
	"errors"
	"path"
	"sort"
	"strings"
	"time"
)

// Kinds of Entry.
const (
	KindDir   = "dir"
	KindFile  = "file"
	KindLink  = "link"
	KindOther = "other" // a socket, FIFO or device
)

// Entry is one name in a folder.
type Entry struct {
	Name     string
	Kind     string
	Size     int64
	Modified time.Time
}

// Errors a caller explains to the person.
var (
	ErrOutside     = errors.New("that path leads outside the folder")
	ErrNotFound    = errors.New("no such file or folder")
	ErrNotFolder   = errors.New("not a folder")
	ErrNotFile     = errors.New("not a regular file")
	ErrIsFolder    = errors.New("a folder, not a file")
	ErrUnsupported = errors.New("browsing files needs Linux 5.6 or newer")
	ErrExists      = errors.New("something by that name is already there")
	ErrNotEmpty    = errors.New("the folder isn't empty")
	ErrRoot        = errors.New("the panel never writes as root")
	ErrDenied      = errors.New("the owner may not change that")
	// ErrReadOnly means the file system (or the helper's sandbox: /usr
	// and /boot are read-only to it) doesn't take writes.
	ErrReadOnly = errors.New("read-only file system")
)

// maxPathLen is Linux's PATH_MAX.
const maxPathLen = 4096

// ValidRelPath accepts a clean path inside the folder: "" for the folder
// itself, "src/app.ts" for a file in it. Absolute paths, "..", "./x" and
// doubled slashes are refused rather than cleaned, so what is shown is
// exactly what was asked for.
func ValidRelPath(p string) bool {
	if p == "" {
		return true
	}
	if len(p) > maxPathLen || strings.ContainsRune(p, 0) || strings.HasPrefix(p, "/") || path.Clean(p) != p {
		return false
	}
	for _, part := range strings.Split(p, "/") {
		if part == ".." || part == "." {
			return false
		}
	}
	return true
}

// ValidAbsPath accepts a clean absolute path: "/", "/etc/nginx". Relative
// paths, "..", trailing and doubled slashes are refused rather than cleaned,
// so what is opened is exactly what was asked for (the page resolves "~",
// ".." and relative paths before asking).
func ValidAbsPath(p string) bool {
	if p == "/" {
		return true
	}
	return len(p) <= maxPathLen && path.IsAbs(p) && path.Clean(p) == p && !containsNUL(p)
}

func containsNUL(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] == 0 {
			return true
		}
	}
	return false
}

// SortEntries puts folders first, then names in a case-blind order, the
// way file managers do.
func SortEntries(entries []Entry) {
	sort.Slice(entries, func(a, b int) bool {
		da, db := entries[a].Kind == KindDir, entries[b].Kind == KindDir
		if da != db {
			return da
		}
		la, lb := strings.ToLower(entries[a].Name), strings.ToLower(entries[b].Name)
		if la != lb {
			return la < lb
		}
		return entries[a].Name < entries[b].Name
	})
}
