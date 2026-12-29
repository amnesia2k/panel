package recipes

import (
	"context"
	"fmt"
	"os"
	"sync"
	"time"

	"panel/helper/internal/execx"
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
	upgrades Upgrades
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

func cachedUpgradable(stamp string) (Upgrades, bool) {
	upgradableCache.Lock()
	defer upgradableCache.Unlock()
	if stamp == "" || stamp != upgradableCache.stamp {
		return Upgrades{}, false
	}
	return upgradableCache.upgrades, true
}

func storeUpgradable(stamp string, u Upgrades) {
	upgradableCache.Lock()
	defer upgradableCache.Unlock()
	upgradableCache.stamp, upgradableCache.upgrades = stamp, u
}

// Upgrades is what `apt-get upgrade` would upgrade now.
type Upgrades struct {
	Packages []string
	// Security are the packages among them with a security fix.
	Security []string
	// ListsAge is how long ago the package lists were refreshed; NoLists
	// when there are none.
	ListsAge time.Duration
}

// NoLists is the age of package lists that were never fetched.
const NoLists = time.Duration(1<<62 - 1)

// listsRefreshTimeout bounds the panel's own apt-get update: a few mirrors
// on a slow line, not a hung one.
const listsRefreshTimeout = 5 * time.Minute

// RefreshLists runs apt-get update, which only fetches the package lists
// (nothing is installed). It fails at once when apt is busy, rather than
// waiting: the caller tries again later.
func RefreshLists(ctx context.Context) error {
	res, err := execx.Run(ctx, execx.Cmd{Path: aptGet, Args: []string{"-q", "update"}, Timeout: listsRefreshTimeout, MaxOutput: 1 << 20})
	if err != nil {
		return fmt.Errorf("apt-get update: %w", err)
	}
	if res.ExitCode != 0 {
		return fmt.Errorf("apt-get update exited %d: %s", res.ExitCode, lastLine(res.Stderr))
	}
	return nil
}
