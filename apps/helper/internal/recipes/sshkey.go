package recipes

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
)

// sshKeyTypes are the public key algorithms OpenSSH 8.x+ accepts by
// default. ssh-dss is gone from OpenSSH; options like command="..." are
// refused by requiring the line to start with a type.
var sshKeyTypes = []string{
	"ssh-ed25519",
	"ssh-rsa",
	"ecdsa-sha2-nistp256",
	"ecdsa-sha2-nistp384",
	"ecdsa-sha2-nistp521",
	"sk-ssh-ed25519@openssh.com",
	"sk-ecdsa-sha2-nistp256@openssh.com",
}

// maxSSHKeyLength fits a 16384-bit RSA key with a long comment.
const maxSSHKeyLength = 8 << 10

// sshCommentPattern keeps comments to what ssh-keygen writes (user@host,
// names, dates): nothing that could start a second key or an option.
var sshCommentPattern = regexp.MustCompile(`^[A-Za-z0-9 @._+:()=,/-]{0,200}$`)

// ParseSSHKey checks one public key line and returns it normalised to
// single spaces. The base64 body must decode, and must name the same
// algorithm as the line, so a pasted private key or random text is refused.
func ParseSSHKey(line string) (string, error) {
	line = strings.TrimSpace(line)
	if len(line) > maxSSHKeyLength {
		return "", errors.New("is too long for a public key")
	}
	if strings.ContainsAny(line, "\r\n") {
		return "", errors.New("must be one key on one line")
	}
	if strings.Contains(line, "PRIVATE KEY") {
		return "", errors.New("is a private key: paste the public key (the .pub file) instead")
	}
	fields := strings.Fields(line)
	if len(fields) < 2 {
		return "", errors.New("must look like: ssh-ed25519 AAAA… you@laptop")
	}
	kind, body := fields[0], fields[1]
	if !slices.Contains(sshKeyTypes, kind) {
		return "", fmt.Errorf("key type %q isn't supported; use ssh-ed25519, ssh-rsa or ecdsa", kind)
	}
	blob, err := base64.StdEncoding.DecodeString(body)
	if err != nil || len(blob) < 4 {
		return "", errors.New("the key's body isn't valid base64")
	}
	n := binary.BigEndian.Uint32(blob)
	if uint64(n)+4 > uint64(len(blob)) || !bytes.Equal(blob[4:4+n], []byte(kind)) {
		return "", errors.New("the key's body doesn't match its type")
	}
	comment := strings.Join(fields[2:], " ")
	if !sshCommentPattern.MatchString(comment) {
		return "", errors.New("the key's comment has characters that aren't allowed")
	}
	if comment == "" {
		return kind + " " + body, nil
	}
	return kind + " " + body + " " + comment, nil
}

// sshKeyID is the part of a key line that identifies the key: type and
// body, without the comment.
func sshKeyID(line string) string {
	f := strings.Fields(line)
	if len(f) < 2 {
		return ""
	}
	// authorized_keys lines may start with options; find the type.
	for i := 0; i+1 < len(f); i++ {
		if slices.Contains(sshKeyTypes, f[i]) {
			return f[i] + " " + f[i+1]
		}
	}
	return ""
}

// shortKey is how a key is named in summaries: type, the end of its body,
// and its comment.
func shortKey(line string) string {
	f := strings.Fields(line)
	if len(f) < 2 {
		return line
	}
	body := f[1]
	if len(body) > 12 {
		body = "…" + body[len(body)-12:]
	}
	out := f[0] + " " + body
	if len(f) > 2 {
		out += " (" + strings.Join(f[2:], " ") + ")"
	}
	return out
}
