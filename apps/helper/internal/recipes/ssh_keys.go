package recipes

import (
	"bufio"
	"bytes"
	"regexp"
	"slices"
	"strings"
	"time"
)

// KeyLineFingerprint is the SHA256 fingerprint (as ssh-keygen -lf prints
// it) of the key on one authorized_keys line, options and comment
// allowed. "" when the line has no key.
func KeyLineFingerprint(line string) string {
	id := sshKeyID(line)
	if id == "" {
		return ""
	}
	fp, err := KeyFingerprint(id)
	if err != nil {
		return ""
	}
	return fp
}

// fingerprintPattern is the shape KeyFingerprint makes: 32 bytes are 43
// base64 characters without padding.
var fingerprintPattern = regexp.MustCompile(`^SHA256:[A-Za-z0-9+/]{43}$`)

// AuthorizedKey is one key line of an authorized_keys file.
type AuthorizedKey struct {
	// Index is the line's position in the file (0-based), so a removal can
	// name the exact line.
	Index int
	Type  string
	// Comment is the label after the key (often user@computer).
	Comment string
	// Options come before the type (command="...", from="..."): shown,
	// never edited.
	Options     string
	Fingerprint string
	// ID is type and body, the part that identifies the key.
	ID string
}

// ParseAuthorizedKeys lists the key lines of an authorized_keys file.
// Comments, blank lines and lines with no key the helper knows are left
// out; they stay in the file untouched.
func ParseAuthorizedKeys(content string) []AuthorizedKey {
	var out []AuthorizedKey
	for i, line := range strings.Split(content, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		f := strings.Fields(trimmed)
		at := slices.IndexFunc(f, func(s string) bool { return slices.Contains(sshKeyTypes, s) })
		if at < 0 || at+1 >= len(f) {
			continue
		}
		fp := KeyLineFingerprint(trimmed)
		if fp == "" {
			continue
		}
		out = append(out, AuthorizedKey{
			Index: i, Type: f[at], Comment: strings.Join(f[at+2:], " "), Options: strings.Join(f[:at], " "),
			Fingerprint: fp, ID: f[at] + " " + f[at+1],
		})
	}
	return out
}

// WithoutKeyLines removes the lines whose key has this fingerprint and
// keeps every other byte of the file as it was: other keys, comments,
// blank lines, the line endings and whether the file ends in a newline.
func WithoutKeyLines(content, fingerprint string) (string, int) {
	lines := strings.Split(content, "\n")
	out := make([]string, 0, len(lines))
	removed := 0
	for _, line := range lines {
		if KeyLineFingerprint(strings.TrimSpace(line)) == fingerprint {
			removed++
			continue
		}
		out = append(out, line)
	}
	return strings.Join(out, "\n"), removed
}

// KeyLogin is one "Accepted publickey" line from sshd's journal.
type KeyLogin struct {
	User        string
	From        string
	Fingerprint string
	// At is when it happened; zero when the line carried no time.
	At time.Time
}

// ParseKeyLoginLines reads "Accepted publickey for alice from 203.0.113.7
// port 51234 ssh2: ED25519 SHA256:..." lines. With journalctl's
// short-iso output the line starts with its time, which is kept.
func ParseKeyLoginLines(out []byte) []KeyLogin {
	var logins []KeyLogin
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(make([]byte, 64<<10), 1<<20)
	for sc.Scan() {
		line := sc.Text()
		i := strings.Index(line, keyLoginMarker)
		if i < 0 {
			continue
		}
		f := strings.Fields(line[i+len(keyLoginMarker):])
		if len(f) == 0 {
			continue
		}
		login := KeyLogin{User: f[0]}
		for j := 1; j+1 < len(f); j++ {
			if f[j] == "from" {
				login.From = f[j+1]
			}
		}
		for _, field := range f {
			if fingerprintPattern.MatchString(field) {
				login.Fingerprint = field
			}
		}
		if stamp, _, ok := strings.Cut(line, " "); ok {
			if t, err := time.Parse("2006-01-02T15:04:05-0700", stamp); err == nil {
				login.At = t
			} else if t, err := time.Parse(time.RFC3339, stamp); err == nil {
				login.At = t
			}
		}
		logins = append(logins, login)
	}
	return logins
}

// sshLoginRecent is how recent a key login must be to prove a key works,
// matching the journal window the ssh-hardening guard reads (7 days).
const sshLoginRecent = 7 * 24 * time.Hour

// sshKeyRecentUse is when removing a key earns a warning first: someone
// logged in with it within the last day.
const sshKeyRecentUse = 24 * time.Hour

// KeyID is the part of a key line that identifies the key (type and body),
// "" when the line holds none.
func KeyID(line string) string { return sshKeyID(line) }

// ValidUsername reports a name of the shape useradd accepts.
func ValidUsername(s string) bool { return usernamePattern.MatchString(s) }

// ValidFingerprint reports a SHA256 key fingerprint.
func ValidFingerprint(s string) bool { return fingerprintPattern.MatchString(s) }
