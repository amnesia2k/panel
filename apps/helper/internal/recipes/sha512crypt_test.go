package recipes

import (
	"strings"
	"testing"
)

// The expected values are from `openssl passwd -6 -salt <salt> <password>`;
// the first is also the specification's own example.
func TestSHA512CryptMatchesOpenSSL(t *testing.T) {
	cases := []struct{ password, salt, want string }{
		{"Hello world!", "saltstring", "$6$saltstring$svn8UoSVapNtMuq1ukKS4tPQd8iKwSMHWjl/O817G3uBnIFNjnQJuesI68u4OTLiBFdcbYEdFCoEOfaS35inz1"},
		{"a much longer password than sixty-four bytes in length for the repeat path!!", "abc",
			"$6$abc$tWlz1LcDZ0Ubktez3//9RBamyYKylD7nG5HuMYN.u8qRM7UJbkZTKmJ00sOBU.ifCxs67SxXgBaQu.kJ3bLZf1"},
	}
	for _, c := range cases {
		got, err := sha512Crypt(c.password, c.salt)
		if err != nil || got != c.want {
			t.Errorf("sha512Crypt(%q, %q)\n got %s %v\nwant %s", c.password, c.salt, got, err, c.want)
		}
	}
}

func TestHashPasswordUsesAFreshSalt(t *testing.T) {
	a, _ := HashPasswordSHA512Crypt("correct horse battery")
	b, _ := HashPasswordSHA512Crypt("correct horse battery")
	if a == b || !strings.HasPrefix(a, "$6$") || len(strings.Split(a, "$")[2]) != cryptSaltLength {
		t.Fatalf("hashes: %s %s", a, b)
	}
}
