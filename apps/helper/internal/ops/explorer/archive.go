package explorer

import (
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// Limits for unpacking an archive, so a zip bomb can't fill the disk.
const (
	// maxExtractEntries is how many names one archive may unpack.
	maxExtractEntries = 100_000
	// maxExtractBytes caps what one archive may unpack, whatever the free
	// space (which also caps it, less the space to keep free).
	maxExtractBytes = 20 << 30
)

// cleanEntryName checks one name inside an archive and returns it clean,
// or false when it would land outside the folder it is unpacked into: an
// absolute path, any "..", or nothing at all (zip slip).
func cleanEntryName(name string) (string, bool) {
	name = strings.ReplaceAll(name, "\\", "/")
	if name == "" || strings.HasPrefix(name, "/") || strings.ContainsRune(name, 0) {
		return "", false
	}
	for _, part := range strings.Split(name, "/") {
		if part == ".." {
			return "", false
		}
	}
	clean := path.Clean(name)
	if clean == "." || clean == ".." || strings.HasPrefix(clean, "../") {
		return "", false
	}
	return clean, true
}

// safeLinkTarget reports whether a link at rel (inside the folder) pointing
// at target stays inside the folder: relative, and never climbing out.
func safeLinkTarget(rel, target string) bool {
	if target == "" || path.IsAbs(target) || strings.ContainsRune(target, 0) {
		return false
	}
	joined := path.Clean(path.Join(path.Dir(rel), target))
	return joined != ".." && !strings.HasPrefix(joined, "../")
}

// archiveFormat tells the kind of archive from its name: "tar.gz", "tar",
// "zip", or "" for anything else.
func archiveFormat(name string) string {
	n := strings.ToLower(name)
	switch {
	case strings.HasSuffix(n, ".tar.gz"), strings.HasSuffix(n, ".tgz"):
		return "tar.gz"
	case strings.HasSuffix(n, ".tar"):
		return "tar"
	case strings.HasSuffix(n, ".zip"):
		return "zip"
	}
	return ""
}

// stagingAge is how long an unfinished upload or download waits in the
// staging folder before it is cleaned up (PLAN.md 5.11.4: an hour).
const stagingAge = time.Hour

// cleanStaging removes files in dir older than stagingAge, except those
// keep names (transfers still in use), and returns what it removed.
func cleanStaging(dir string, now time.Time, keep map[string]bool) []string {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var removed []string
	for _, e := range entries {
		if keep[e.Name()] {
			continue
		}
		info, err := e.Info()
		if err != nil || now.Sub(info.ModTime()) < stagingAge {
			continue
		}
		if os.RemoveAll(filepath.Join(dir, e.Name())) == nil {
			removed = append(removed, e.Name())
		}
	}
	sort.Strings(removed)
	return removed
}

// validName reports whether n names one entry in a folder: never a path
// that climbs out (a/../b) or the folder itself.
func validName(n string) bool {
	return n != "" && n != "." && n != ".." && !strings.Contains(n, "/")
}
