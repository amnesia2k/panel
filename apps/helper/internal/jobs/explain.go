package jobs

import "strings"

// explanation turns a known failure into advice a person can act on.
type explanation struct {
	// any of these substrings (lower case) in the error picks this hint.
	match []string
	hint  string
	// downloads limits the hint to steps that fetch packages: "connection
	// refused" from an app that didn't start isn't the package mirror.
	downloads bool
}

// downloadKinds are the step kinds that fetch from a package mirror or a
// release server.
var downloadKinds = []string{"apt.", "go.install", "node.install", "nvm.install"}

// explanations are checked in order; the first match wins. They cover what
// actually goes wrong on VPSs: another package manager running, no network
// or DNS, a missing package, a full disk, and broken dpkg state.
var explanations = []explanation{
	{
		match: []string{"could not get lock", "unable to acquire the dpkg frontend lock", "unable to lock"},
		hint:  "Another program was installing packages and didn't finish within 10 minutes (often the daily automatic update, or someone running apt in a terminal). Wait for it to end, then apply again.",
	},
	{
		match:     []string{"temporary failure resolving", "could not resolve", "name or service not known"},
		hint:      "The server couldn't look up the package mirror's address. Check its DNS settings (/etc/resolv.conf) and that it can reach the internet.",
		downloads: true,
	},
	{
		match:     []string{"failed to fetch", "connection timed out", "connection refused", "network is unreachable", "no route to host"},
		hint:      "The server couldn't download from the package mirror. Check its internet connection and any outbound firewall, then apply again.",
		downloads: true,
	},
	{
		match: []string{"unable to locate package", "has no installation candidate"},
		hint:  "This distribution's package lists don't have that package. The recipe may not support this OS version yet.",
	},
	{
		match: []string{"no space left on device", "you don't have enough free space"},
		hint:  "The disk is full. Free some space (old logs, unused Docker images, old kernels) and apply again.",
	},
	{
		match: []string{"dpkg was interrupted", "you must manually run 'sudo dpkg --configure -a'"},
		hint:  "An earlier package install was cut off. Run `sudo dpkg --configure -a` once in a terminal to finish it, then apply again.",
	},
	{
		match: []string{"unmet dependencies", "held broken packages"},
		hint:  "The package manager has conflicting packages. Run `sudo apt-get -f install` in a terminal to see and fix the conflict.",
	},
	{
		match: []string{"doesn't exist: is the program that reads it installed?"},
		hint:  "The folder for this settings file is missing, which usually means the program that reads it isn't installed.",
	},
	{
		match: []string{"sshd -t", "sshd: bad configuration", "sshd_config"},
		hint:  "The SSH server rejected the new settings, so they weren't loaded and your SSH access is unchanged.",
	},
}

// Explain returns plain-English advice for an error from a step of the
// given kind, or "" when the error isn't one the panel recognises.
func Explain(kind, err string) string {
	lower := strings.ToLower(err)
	for _, e := range explanations {
		if e.downloads && !isDownload(kind) {
			continue
		}
		for _, m := range e.match {
			if strings.Contains(lower, m) {
				return e.hint
			}
		}
	}
	return ""
}

func isDownload(kind string) bool {
	for _, k := range downloadKinds {
		if strings.HasPrefix(kind, k) {
			return true
		}
	}
	return false
}
