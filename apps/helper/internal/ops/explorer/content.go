package explorer

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"path"
	"regexp"
	"strings"
	"unicode/utf8"

	"panel/helper/internal/protocol"
)

func digest(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

// imageTypes are drawn in the page as images (SVG too, but only ever as
// an <img>, never inlined, so its scripts can't run).
var imageTypes = map[string]bool{"image/png": true, "image/jpeg": true, "image/gif": true, "image/webp": true, "image/svg+xml": true}

func isImage(mime string) bool { return imageTypes[mime] }

// contentType sniffs a file's type from its first bytes, as browsers do;
// SVG is told apart by its name and opening tag.
func contentType(name string, data []byte) string {
	mime := http.DetectContentType(data)
	if strings.HasSuffix(strings.ToLower(name), ".svg") && bytes.Contains(data[:min(len(data), 1024)], []byte("<svg")) {
		return "image/svg+xml"
	}
	if i := strings.IndexByte(mime, ';'); i >= 0 {
		mime = mime[:i]
	}
	return mime
}

// magic are the starts of common binary files, for the info panel's
// one-line description (what file(1) would print, shortened).
var magic = []struct {
	prefix string
	what   string
}{
	{"\x7fELF", "ELF program or library"},
	{"\x1f\x8b", "gzip archive"},
	{"PK\x03\x04", "zip archive"},
	{"BZh", "bzip2 archive"},
	{"\xfd7zXZ\x00", "xz archive"},
	{"\x28\xb5\x2f\xfd", "zstd archive"},
	{"%PDF-", "PDF document"},
	{"SQLite format 3\x00", "SQLite database"},
	{"#!", "script"},
	{"-----BEGIN", "PEM certificate or key"},
}

// describe says what a file is, in a few words.
func describe(kind protocol.FilesKind, typ, name string, head []byte) string {
	switch kind {
	case protocol.FilesKindDir:
		return "folder"
	case protocol.FilesKindLink:
		return "symbolic link"
	case protocol.FilesKindOther:
		return typ
	}
	if len(head) == 0 {
		return "empty, or not readable as this account"
	}
	for _, m := range magic {
		if bytes.HasPrefix(head, []byte(m.prefix)) {
			if m.what == "script" {
				line, _, _ := bytes.Cut(head, []byte("\n"))
				return "script (" + strings.TrimSpace(string(line[2:])) + ")"
			}
			return m.what
		}
	}
	if mime := contentType(name, head); strings.HasPrefix(mime, "image/") {
		return strings.ToUpper(strings.TrimPrefix(mime, "image/")) + " image"
	}
	if bytes.IndexByte(head, 0) >= 0 {
		return "binary data"
	}
	if utf8.Valid(head) {
		for _, b := range head {
			if b >= 0x80 {
				return "UTF-8 text"
			}
		}
		return "ASCII text"
	}
	return "text (not UTF-8)"
}

// markerLine is Panel's marker comment in the files it manages (PLAN.md 5.2).
var markerLine = regexp.MustCompile(`Managed by Panel\s+[—-]+\s+id:\s*([A-Za-z0-9._:-]{1,80})`)

// panelMarker returns the id in Panel's marker, or "".
func panelMarker(head []byte) string {
	if m := markerLine.FindSubmatch(head); m != nil {
		return string(m[1])
	}
	return ""
}

// splitCompletion splits what was typed into the folder to look in and
// the start of the name: "/etc/ngi" → ("/etc", "ngi"), "/etc/" → ("/etc", "").
func splitCompletion(p string) (dir, prefix string) {
	i := strings.LastIndexByte(p, '/')
	if i < 0 {
		return "", p
	}
	dir, prefix = p[:i], p[i+1:]
	if dir == "" {
		dir = "/"
	}
	return dir, prefix
}

// commonPrefix is the longest start every match shares: Tab fills that in.
func commonPrefix(matches []protocol.FilesCompleteResultMatchesElem) string {
	if len(matches) == 0 {
		return ""
	}
	common := matches[0].Name
	for _, m := range matches[1:] {
		for !strings.HasPrefix(m.Name, common) {
			_, size := utf8.DecodeLastRuneInString(common)
			common = common[:len(common)-size]
		}
	}
	return common
}

// matcher matches names as find -iname does when the query has a wildcard,
// and as a case-blind "contains" otherwise.
func matcher(query string) func(string) bool {
	q := strings.ToLower(query)
	if strings.ContainsAny(q, "*?[") {
		if _, err := path.Match(q, ""); err == nil {
			return func(name string) bool {
				ok, _ := path.Match(q, strings.ToLower(name))
				return ok
			}
		}
	}
	return func(name string) bool { return strings.Contains(strings.ToLower(name), q) }
}
