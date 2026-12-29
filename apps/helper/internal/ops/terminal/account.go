package terminal

import (
	"bufio"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/user"
	"path"
	"strconv"
	"strings"
)

// Account is who a shell runs as.
type Account struct {
	Name  string
	UID   uint32
	GID   uint32
	Home  string
	Shell string
	// Groups are every group id the account is in, the primary one
	// included (what initgroups gives it).
	Groups []uint32
}

// AccountLookup finds an account. The real one is SystemAccount.
type AccountLookup func(name string) (Account, error)

// SystemAccount reads an account from the system (NSS, so LDAP accounts
// count) and its login shell from /etc/passwd, which os/user doesn't give.
func SystemAccount(name string) (Account, error) {
	u, err := user.Lookup(name)
	if err != nil {
		return Account{}, err
	}
	uid, err := strconv.ParseUint(u.Uid, 10, 32)
	if err != nil {
		return Account{}, err
	}
	gid, err := strconv.ParseUint(u.Gid, 10, 32)
	if err != nil {
		return Account{}, err
	}
	acct := Account{Name: name, UID: uint32(uid), GID: uint32(gid), Home: u.HomeDir, Shell: passwdShell("/etc/passwd", name)}
	ids, _ := u.GroupIds()
	for _, id := range ids {
		if g, err := strconv.ParseUint(id, 10, 32); err == nil {
			acct.Groups = append(acct.Groups, uint32(g))
		}
	}
	if len(acct.Groups) == 0 {
		acct.Groups = []uint32{acct.GID}
	}
	return acct, nil
}

// passwdShell is the seventh field of name's line, or "" when it isn't
// there (an account from LDAP has no line).
func passwdShell(file, name string) string {
	f, err := os.Open(file) // #nosec G304 -- a fixed system file
	if err != nil {
		return ""
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		fields := strings.Split(sc.Text(), ":")
		if len(fields) == 7 && fields[0] == name {
			return fields[6]
		}
	}
	return ""
}

// noLoginShells mark accounts that must not get a shell (service accounts).
var noLoginShells = map[string]bool{"nologin": true, "false": true}

// pickShell checks the account's login shell. A missing one falls back to
// /bin/sh with a notice; nologin and false refuse, since that is the
// account saying it has no shell.
func pickShell(a Account, exists func(string) bool) (shell, notice string, err error) {
	if noLoginShells[path.Base(a.Shell)] {
		return "", "", fmt.Errorf("%s's login shell is %s, so it can't have a terminal (it is meant for services, not people)", a.Name, a.Shell)
	}
	if a.Shell != "" && strings.HasPrefix(a.Shell, "/") && exists(a.Shell) {
		return a.Shell, "", nil
	}
	shown := a.Shell
	if shown == "" {
		shown = "(none)"
	}
	return "/bin/sh", fmt.Sprintf("%s's login shell %s isn't installed, so this terminal runs /bin/sh. Change the shell in Settings › Your terminal.", a.Name, shown), nil
}

// executable reports whether a file exists and someone may run it.
func executable(p string) bool {
	info, err := os.Stat(p)
	return err == nil && info.Mode().IsRegular() && info.Mode().Perm()&0o111 != 0
}

// DirStat is what the start-folder check needs about one folder.
type DirStat struct {
	IsDir bool
	Mode  fs.FileMode
	UID   uint32
	GID   uint32
}

// StatFunc stats a path (following links, as chdir does).
type StatFunc func(p string) (DirStat, error)

// mayEnter reports whether the account may cd into dir: search (x)
// permission on every folder from / down, as the kernel checks it. ACLs
// aren't read; the shell's own chdir is still the real check.
func mayEnter(a Account, dir string, stat StatFunc) (bool, error) {
	parts := []string{"/"}
	cur := "/"
	for _, p := range strings.Split(strings.Trim(dir, "/"), "/") {
		if p == "" {
			continue
		}
		cur = path.Join(cur, p)
		parts = append(parts, cur)
	}
	for _, p := range parts {
		st, err := stat(p)
		if err != nil {
			return false, err
		}
		if !st.IsDir {
			return false, errNotDir
		}
		if a.UID == 0 {
			continue
		}
		if !searchable(a, st) {
			return false, nil
		}
	}
	return true, nil
}

var errNotDir = errors.New("not a folder")

func searchable(a Account, st DirStat) bool {
	perm := st.Mode.Perm()
	if st.UID == a.UID {
		return perm&0o100 != 0
	}
	for _, g := range a.Groups {
		if g == st.GID {
			return perm&0o010 != 0
		}
	}
	return perm&0o001 != 0
}

// startDir works out the shell's working folder: the folder asked for,
// else home when asked, else /. One the account can't open falls back to
// / with a notice saying why.
func startDir(a Account, dir *string, home bool, stat StatFunc) (string, string, error) {
	want := "/"
	switch {
	case dir != nil:
		if !strings.HasPrefix(*dir, "/") || strings.ContainsRune(*dir, 0) {
			return "", "", errors.New("the start folder must be an absolute path")
		}
		want = path.Clean(*dir)
	case home && a.Home != "":
		want = path.Clean(a.Home)
	}
	if want == "/" {
		return "/", "", nil
	}
	ok, err := mayEnter(a, want, stat)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return "/", fmt.Sprintf("%s doesn't exist, so the terminal starts in /.", want), nil
	case errors.Is(err, errNotDir):
		return "/", fmt.Sprintf("%s isn't a folder, so the terminal starts in /.", want), nil
	case err != nil:
		return "/", fmt.Sprintf("%s couldn't be checked (%v), so the terminal starts in /.", want, err), nil
	case !ok:
		return "/", fmt.Sprintf("%s can't open %s, so the terminal starts in /.", a.Name, want), nil
	}
	return want, "", nil
}

// loginDefsPath is PATH as login(1) sets it: ENV_SUPATH for root,
// ENV_PATH for everyone else, from /etc/login.defs.
func loginDefsPath(file string, root bool) string {
	key, fallback := "ENV_PATH", "/usr/local/bin:/usr/bin:/bin"
	if root {
		key, fallback = "ENV_SUPATH", "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
	}
	f, err := os.Open(file) // #nosec G304 -- a fixed system file
	if err != nil {
		return fallback
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		fields := strings.Fields(sc.Text())
		if len(fields) != 2 || fields[0] != key {
			continue
		}
		v := strings.TrimPrefix(fields[1], "PATH=")
		if v != "" && !strings.ContainsAny(v, "\"'$`") {
			return v
		}
	}
	return fallback
}

// localeLang is LANG from /etc/default/locale (Debian and Ubuntu), or
// C.UTF-8, which every supported release has.
func localeLang(file string) string {
	const fallback = "C.UTF-8"
	f, err := os.Open(file) // #nosec G304 -- a fixed system file
	if err != nil {
		return fallback
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		v, ok := strings.CutPrefix(line, "LANG=")
		if !ok {
			continue
		}
		v = strings.Trim(v, `"'`)
		if v != "" && !strings.ContainsAny(v, " \t\"'$`") {
			return v
		}
	}
	return fallback
}
