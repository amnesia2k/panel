package recipes

import (
	"context"
	"slices"
	"time"
)

// BaseProber answers the probes beyond packages, time zone, files and
// units with "nothing there": no users, no firewall, no swap, fresh
// package lists. Test fakes embed it and override what they care about.
type BaseProber struct{}

// SimulateRemove removes exactly what was asked.
func (BaseProber) SimulateRemove(_ context.Context, p []string) ([]string, error) {
	return slices.Clone(p), nil
}

// Upgradable finds nothing to upgrade on fresh lists.
func (BaseProber) Upgradable(context.Context) ([]string, time.Duration, error) { return nil, 0, nil }

// PendingUpgrades finds nothing to upgrade on fresh lists.
func (BaseProber) PendingUpgrades(context.Context) (Upgrades, error) { return Upgrades{}, nil }

// User finds no one.
func (BaseProber) User(context.Context, string) (UserInfo, error) { return UserInfo{}, nil }

// AdminUsers finds no one.
func (BaseProber) AdminUsers(context.Context) ([]string, error) { return nil, nil }

// SSHKeyLogins finds none.
func (BaseProber) SSHKeyLogins(context.Context, []string) ([]string, error) { return nil, nil }

// SSHPorts is the default port.
func (BaseProber) SSHPorts(context.Context) ([]int, error) { return []int{22}, nil }

// PanelPort is the default panel port.
func (BaseProber) PanelPort() int { return 8443 }

// Firewall is not installed.
func (BaseProber) Firewall(context.Context) (FirewallState, error) { return FirewallState{}, nil }

// Swap is none, with plenty of disk.
func (BaseProber) Swap(context.Context) (SwapState, error) {
	return SwapState{Files: map[string]int64{}, FreeBytes: 100 << 30, MemBytes: 1 << 30}, nil
}

// Hostname is a fixed name.
func (BaseProber) Hostname(context.Context) (string, error) { return "vps", nil }

// OS is Debian 12.
func (BaseProber) OS(context.Context) (OSRelease, error) {
	return OSRelease{ID: "debian", Codename: "bookworm", Pretty: "Debian GNU/Linux 12 (bookworm)"}, nil
}

// AptSourcesMentioning finds none.
func (BaseProber) AptSourcesMentioning(context.Context, string) ([]string, error) { return nil, nil }

// UnitExists says every unit exists.
func (BaseProber) UnitExists(context.Context, string) (bool, error) { return true, nil }

// RunningContainers says Docker runs nothing.
func (BaseProber) RunningContainers(context.Context) (int, error) { return 0, nil }

// FileSHA256 finds no file.
func (BaseProber) FileSHA256(context.Context, string) (string, bool, error) { return "", false, nil }

// ListDir finds an empty directory.
func (BaseProber) ListDir(context.Context, string) ([]string, error) { return nil, nil }

// DatabaseHas finds nothing.
func (BaseProber) DatabaseHas(context.Context, string, string, string) (bool, error) {
	return false, nil
}

// Readlink finds nothing.
func (BaseProber) Readlink(context.Context, string) (string, bool, error) { return "", false, nil }

// DirInfo finds no folder.
func (BaseProber) DirInfo(context.Context, string) (DirInfo, error) { return DirInfo{}, nil }

// LookupHost resolves every name to 203.0.113.10.
func (BaseProber) LookupHost(context.Context, string) ([]string, error) {
	return []string{"203.0.113.10"}, nil
}

// PublicAddresses is 203.0.113.10.
func (BaseProber) PublicAddresses(context.Context) ([]string, error) {
	return []string{"203.0.113.10"}, nil
}

// RunAsUser runs nothing and prints nothing.
func (BaseProber) RunAsUser(context.Context, string, []string, []string, []byte) ([]byte, error) {
	return nil, nil
}

// Listening finds nothing listening.
func (BaseProber) Listening(context.Context) ([]ListeningPort, error) { return nil, nil }

// DirExists says every directory exists.
func (BaseProber) DirExists(context.Context, string) (bool, error) { return true, nil }

// Processes: nothing runs.
func (BaseProber) Processes(context.Context) ([]ProcessInfo, error) { return nil, nil }

// Containers: no Docker.
func (BaseProber) Containers(context.Context) ([]ContainerInfo, error) { return nil, nil }

// AppFolderInfo: an empty folder.
func (BaseProber) AppFolderInfo(context.Context, string) (AppFolder, error) { return AppFolder{}, nil }

// People: nobody.
func (BaseProber) People(context.Context) ([]Person, error) { return nil, nil }

// PasswordUsable finds no password.
func (BaseProber) PasswordUsable(context.Context, string) (bool, error) { return false, nil }

// SSHEffective is OpenSSH's defaults on port 22: password login on.
func (BaseProber) SSHEffective(context.Context, string) (SSHSettings, error) {
	return SSHSettings{"port": {"22"}, "passwordauthentication": {"yes"}, "kbdinteractiveauthentication": {"no"}}, nil
}

// KeyLoginsOf finds none.
func (BaseProber) KeyLoginsOf(context.Context, string, time.Time) ([]KeyLogin, error) {
	return nil, nil
}

// PanelAddedKeys finds none.
func (BaseProber) PanelAddedKeys(context.Context, string) ([]string, error) { return nil, nil }
