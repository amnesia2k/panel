package jobs

import (
	"strings"
	"testing"
)

func TestExplain(t *testing.T) {
	cases := map[string]string{
		"apt-get exited with code 100: E: Could not get lock /var/lib/dpkg/lock-frontend. It is held by process 812":                                           "Another program",
		"apt-get exited with code 100: E: Unable to locate package nope":                                                                                       "don't have that package",
		"apt-get exited with code 100: W: Failed to fetch http://deb.debian.org/debian/dists/bookworm/InRelease  Temporary failure resolving 'deb.debian.org'": "DNS",
		"write /etc/sysctl.d/x.conf: no space left on device":                                                                                                  "disk is full",
	}
	for err, want := range cases {
		if got := Explain("apt.install", err); !strings.Contains(got, want) {
			t.Errorf("Explain(%q) = %q, want it to mention %q", err, got, want)
		}
	}
	if got := Explain("apt.install", "something new"); got != "" {
		t.Errorf("unknown error explained as %q", got)
	}
	// An app that refuses connections isn't a package mirror problem.
	if got := Explain("app.check", "dial tcp 127.0.0.1:3100: connect: connection refused"); got != "" {
		t.Errorf("app check explained as %q", got)
	}
}
