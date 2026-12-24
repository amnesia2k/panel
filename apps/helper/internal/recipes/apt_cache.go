package recipes

import (
	"fmt"
	"os"
	"sync"
)

// aptStateFiles decide what `apt-get -s upgrade` answers: the installed
// packages (dpkg's status), the package lists (replaced by apt-get
// update), and the sources and pinning. While none of them changes, the
// answer can't either.
var aptStateFiles = []string{
	"/var/lib/dpkg/status",
	"/var/lib/apt/lists",
	"/etc/apt/sources.list",
	"/etc/apt/sources.list.d",
	"/etc/apt/preferences.d",
}

// upgradableCache keeps the last upgrade simulation. It takes 3 to 4
// seconds (apt loads and solves the whole package graph) and the setup
// catalog asks for it on every visit, which made the page slow to open.
var upgradableCache struct {
	sync.Mutex
	stamp    string
	packages []string
}

// aptStamp fingerprints aptStateFiles by size and modification time; ""
// when one can't be read in a way other than "missing", so nothing is
// cached on a guess.
func (p SystemProber) aptStamp() string {
	stamp := ""
	for _, f := range aptStateFiles {
		info, err := os.Stat(p.Root + f)
		switch {
		case os.IsNotExist(err):
			stamp += f + ":-;"
		case err != nil:
			return ""
		default:
			stamp += fmt.Sprintf("%s:%d:%d;", f, info.Size(), info.ModTime().UnixNano())
		}
	}
	return stamp
}

func cachedUpgradable(stamp string) ([]string, bool) {
	upgradableCache.Lock()
	defer upgradableCache.Unlock()
	if stamp == "" || stamp != upgradableCache.stamp {
		return nil, false
	}
	return upgradableCache.packages, true
}

func storeUpgradable(stamp string, packages []string) {
	upgradableCache.Lock()
	defer upgradableCache.Unlock()
	upgradableCache.stamp, upgradableCache.packages = stamp, packages
}
