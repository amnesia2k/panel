package tools

import (
	"bufio"
	"bytes"
	"os"
	"strings"
)

// Package is what dpkg and apt know about one package.
type Package struct {
	Installed bool
	Version   string
	// Candidate is the version apt would install now, "" if none.
	Candidate string
}

// ParseDpkg reads `dpkg-query --show --showformat='${Package}\t${Version}\t${db:Status-Abbrev}\n'`.
// Only "ii" (installed, no error) counts: a package removed but with its
// config files kept shows "rc" and isn't there to run.
func ParseDpkg(out []byte) map[string]Package {
	pkgs := map[string]Package{}
	sc := bufio.NewScanner(bytes.NewReader(out))
	for sc.Scan() {
		f := strings.Split(sc.Text(), "\t")
		if len(f) != 3 {
			continue
		}
		name, _, _ := strings.Cut(f[0], ":") // jq:amd64 on multi-arch servers
		if strings.TrimSpace(f[2]) == "ii" {
			pkgs[name] = Package{Installed: true, Version: f[1]}
		}
	}
	return pkgs
}

// ParseCandidates reads `apt-cache policy <pkg>...`: a "name:" line per
// package, then indented "Installed:" and "Candidate:" lines.
func ParseCandidates(out []byte) map[string]string {
	cand := map[string]string{}
	current := ""
	sc := bufio.NewScanner(bytes.NewReader(out))
	for sc.Scan() {
		line := sc.Text()
		if line != "" && line[0] != ' ' && strings.HasSuffix(line, ":") {
			current, _, _ = strings.Cut(strings.TrimSuffix(line, ":"), ":")
			continue
		}
		if v, ok := strings.CutPrefix(strings.TrimSpace(line), "Candidate:"); ok && current != "" {
			if v = strings.TrimSpace(v); v != "(none)" {
				cand[current] = v
			}
		}
	}
	return cand
}

// binDirs are where a command installed by hand, by a package or by snap
// lands, searched in PATH order for root.
var binDirs = []string{"/usr/local/sbin", "/usr/local/bin", "/usr/sbin", "/usr/bin", "/sbin", "/bin", "/snap/bin"}

// findCommand returns the first executable named cmd in binDirs, under
// root (tests point it at a fake tree), or "".
func findCommand(root, cmd string) string {
	for _, dir := range binDirs {
		info, err := os.Stat(root + dir + "/" + cmd)
		if err == nil && info.Mode().IsRegular() && info.Mode()&0o111 != 0 {
			return dir + "/" + cmd
		}
	}
	return ""
}
