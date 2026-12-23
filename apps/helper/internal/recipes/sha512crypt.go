package recipes

import (
	"crypto/rand"
	"crypto/sha512"
	"errors"
	"strings"
)

// SHA-512 crypt ("$6$", Ulrich Drepper's specification): what Nginx's
// auth_basic checks a password against, through the system's crypt().
// glibc and libxcrypt (every distro the panel supports) read it; bcrypt
// isn't guaranteed. Go's standard library has no implementation.

const (
	cryptAlphabet = "./0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
	// sha512CryptRounds is the specification's default, so the hash carries
	// no rounds= field and every crypt() reads it.
	sha512CryptRounds = 5000
	cryptSaltLength   = 16
)

// sha512CryptOrder is the byte order of the final encoding, three bytes
// at a time, from the specification.
var sha512CryptOrder = [21][3]int{
	{0, 21, 42}, {22, 43, 1}, {44, 2, 23}, {3, 24, 45}, {25, 46, 4}, {47, 5, 26}, {6, 27, 48},
	{28, 49, 7}, {50, 8, 29}, {9, 30, 51}, {31, 52, 10}, {53, 11, 32}, {12, 33, 54}, {34, 55, 13},
	{56, 14, 35}, {15, 36, 57}, {37, 58, 16}, {59, 17, 38}, {18, 39, 60}, {40, 61, 19}, {62, 20, 41},
}

// HashPasswordSHA512Crypt hashes a password with a new random salt.
func HashPasswordSHA512Crypt(password string) (string, error) {
	raw := make([]byte, cryptSaltLength)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	salt := make([]byte, cryptSaltLength)
	for i, b := range raw {
		salt[i] = cryptAlphabet[int(b)%len(cryptAlphabet)]
	}
	return sha512Crypt(password, string(salt))
}

// sha512Crypt is the "$6$<salt>$<hash>" of password with salt.
func sha512Crypt(password, salt string) (string, error) {
	if len(salt) > cryptSaltLength || strings.ContainsAny(salt, "$:\n") {
		return "", errors.New("bad salt")
	}
	pw, s := []byte(password), []byte(salt)

	b := sha512.New()
	b.Write(pw)
	b.Write(s)
	b.Write(pw)
	sumB := b.Sum(nil)

	a := sha512.New()
	a.Write(pw)
	a.Write(s)
	for n := len(pw); n > 0; n -= 64 {
		a.Write(sumB[:min(n, 64)])
	}
	for n := len(pw); n > 0; n >>= 1 {
		if n&1 != 0 {
			a.Write(sumB)
		} else {
			a.Write(pw)
		}
	}
	sumA := a.Sum(nil)

	dp := sha512.New()
	for range pw {
		dp.Write(pw)
	}
	p := repeatTo(dp.Sum(nil), len(pw))

	ds := sha512.New()
	for i := 0; i < 16+int(sumA[0]); i++ {
		ds.Write(s)
	}
	sBytes := repeatTo(ds.Sum(nil), len(s))

	c := sumA
	for i := 0; i < sha512CryptRounds; i++ {
		h := sha512.New()
		if i&1 != 0 {
			h.Write(p)
		} else {
			h.Write(c)
		}
		if i%3 != 0 {
			h.Write(sBytes)
		}
		if i%7 != 0 {
			h.Write(p)
		}
		if i&1 != 0 {
			h.Write(c)
		} else {
			h.Write(p)
		}
		c = h.Sum(nil)
	}

	var out strings.Builder
	out.WriteString("$6$" + salt + "$")
	for _, t := range sha512CryptOrder {
		encode24(&out, c[t[0]], c[t[1]], c[t[2]], 4)
	}
	encode24(&out, 0, 0, c[63], 2)
	return out.String(), nil
}

func repeatTo(block []byte, n int) []byte {
	out := make([]byte, 0, n)
	for len(out) < n {
		out = append(out, block[:min(len(block), n-len(out))]...)
	}
	return out
}

func encode24(out *strings.Builder, b2, b1, b0 byte, n int) {
	w := uint(b2)<<16 | uint(b1)<<8 | uint(b0)
	for range n {
		out.WriteByte(cryptAlphabet[w&0x3f])
		w >>= 6
	}
}
