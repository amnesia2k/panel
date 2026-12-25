// Package totp is two-step login: RFC 6238 time-based codes (what Google
// Authenticator, Aegis, 1Password and Authy all speak) and one-time recovery
// codes. Only the standard library: a few lines of HMAC are easier to audit
// than a dependency.
package totp

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1" // #nosec G505 -- RFC 6238's default, the only one every authenticator app supports; HMAC-SHA1 is not broken by SHA-1 collisions.
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base32"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"net/url"
	"strings"
	"time"
)

const (
	// Period and Digits are RFC 6238's defaults. Apps ignore other values
	// often enough that changing them would break enrolment.
	Period = 30 * time.Second
	Digits = 6
	// skewSteps accepts the code before and after the current one, so a
	// phone clock 30 seconds off still works.
	skewSteps = 1
	// secretBytes is 160 bits, RFC 4226's recommended key length.
	secretBytes = 20
	// RecoveryCodes is how many one-time codes enrolment hands out.
	RecoveryCodes = 10
	// recoveryChars is the length of one recovery code, before the dash.
	recoveryChars = 10
)

// encoding is base32 without padding, as otpauth URIs carry it.
var encoding = base32.StdEncoding.WithPadding(base32.NoPadding)

// NewSecret returns a random base32 secret.
func NewSecret() (string, error) {
	raw := make([]byte, secretBytes)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	return encoding.EncodeToString(raw), nil
}

// Step is the RFC 6238 counter for t.
func Step(t time.Time) int64 { return t.Unix() / int64(Period/time.Second) }

// Code is the code for one step.
func Code(secret string, step int64) (string, error) {
	key, err := encoding.DecodeString(strings.ToUpper(secret))
	if err != nil {
		return "", fmt.Errorf("totp secret: %w", err)
	}
	var msg [8]byte
	binary.BigEndian.PutUint64(msg[:], uint64(step)) // #nosec G115 -- steps since 1970 are positive.
	mac := hmac.New(sha1.New, key)
	mac.Write(msg[:])
	sum := mac.Sum(nil)
	offset := sum[len(sum)-1] & 0x0f
	value := binary.BigEndian.Uint32(sum[offset:offset+4]) & 0x7fffffff
	return fmt.Sprintf("%0*d", Digits, value%1_000_000), nil
}

// Verify checks a code against the steps around now. It returns the step
// that matched, and refuses any step at or before lastStep: a code that was
// already used (seen over a shoulder, replayed from a log) never works twice.
func Verify(secret, code string, now time.Time, lastStep int64) (int64, bool) {
	code = strings.TrimSpace(code)
	if len(code) != Digits {
		return 0, false
	}
	current := Step(now)
	for step := current - skewSteps; step <= current+skewSteps; step++ {
		if step <= lastStep {
			continue
		}
		want, err := Code(secret, step)
		if err != nil {
			return 0, false
		}
		if subtle.ConstantTimeCompare([]byte(want), []byte(code)) == 1 {
			return step, true
		}
	}
	return 0, false
}

// IsCodeShaped reports whether s looks like an app code rather than a
// recovery code.
func IsCodeShaped(s string) bool {
	s = strings.TrimSpace(s)
	if len(s) != Digits {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

// URI is the otpauth:// link the QR code carries. The issuer names the
// server, so someone with several panels can tell their codes apart.
func URI(issuer, account, secret string) string {
	label := url.PathEscape(issuer) + ":" + url.PathEscape(account)
	q := url.Values{}
	q.Set("secret", secret)
	q.Set("issuer", issuer)
	q.Set("algorithm", "SHA1")
	q.Set("digits", fmt.Sprint(Digits))
	q.Set("period", fmt.Sprint(int(Period/time.Second)))
	return "otpauth://totp/" + label + "?" + q.Encode()
}

// recoveryAlphabet leaves out 0/o and 1/l/i, which people misread when
// typing a code from paper.
const recoveryAlphabet = "abcdefghjkmnpqrstuvwxyz23456789"

// NewRecoveryCodes returns codes to show once, and their hashes to keep.
func NewRecoveryCodes() (codes []string, hashes []string, err error) {
	for range RecoveryCodes {
		raw := make([]byte, recoveryChars)
		if _, err := rand.Read(raw); err != nil {
			return nil, nil, err
		}
		var b strings.Builder
		for i, c := range raw {
			if i == recoveryChars/2 {
				b.WriteByte('-')
			}
			b.WriteByte(recoveryAlphabet[int(c)%len(recoveryAlphabet)])
		}
		code := b.String()
		codes = append(codes, code)
		hashes = append(hashes, HashRecovery(code))
	}
	return codes, hashes, nil
}

// HashRecovery hashes a recovery code as typed: case, spaces and dashes
// don't matter. A plain SHA-256 is enough: each code has about 49 bits of
// randomness and the file holding the hashes is root-only.
func HashRecovery(code string) string {
	norm := strings.Map(func(r rune) rune {
		if r == '-' || r == ' ' {
			return -1
		}
		return r
	}, strings.ToLower(strings.TrimSpace(code)))
	sum := sha256.Sum256([]byte(norm))
	return hex.EncodeToString(sum[:])
}
