package explorer

import (
	"context"
	"path"
	"strings"

	"panel/helper/internal/ops/files"
	"panel/helper/internal/ops/services"
	"panel/helper/internal/protocol"
)

// The explorer's rules about paths live here, in the helper, so a page (or
// a compromised API) can't skip them. They are checked against where a
// path really leads (after links), not only how it was spelled.

// stateDir is /var/lib/panel unless the helper was started elsewhere.
func (s *Service) stateDir() string {
	if s.StateDir == "" {
		return "/var/lib/panel"
	}
	return s.StateDir
}

// under reports whether p is dir or inside it.
func under(p, dir string) bool {
	return p == dir || strings.HasPrefix(p, strings.TrimSuffix(dir, "/")+"/")
}

// locked: Panel's own secrets, never read or changed even as root, so a
// stolen panel session can't read the 2FA secrets meant to protect it: the
// TOTP folder, the API's data folder (sessions, the database key), the
// claim token, uploads in progress and the helper's socket folder.
func (s *Service) locked(p string) bool {
	st := s.stateDir()
	for _, dir := range []string{st + "/totp", st + "/api", st + "/uploads", st + "/claim-token", "/run/panel"} {
		if under(p, dir) {
			return true
		}
	}
	return false
}

// panelOwn: the panel's install, config and state. Writes there are
// refused outright rather than allowed with a typed name (PLAN.md lists
// them as protected): the audit log and change journal live in the state
// folder, and a stolen session must not be able to rewrite them.
func (s *Service) panelOwn(p string) bool {
	return under(p, "/etc/panel") || under(p, "/opt/panel") || under(p, s.stateDir())
}

// secretFiles hold system passwords or keys by name.
var secretFiles = []string{"/etc/shadow", "/etc/gshadow", "/etc/shadow-", "/etc/gshadow-", "/etc/security/opasswd", "/etc/panel/config.toml"}

// sshPublic are the files of a .ssh folder that are not private keys.
var sshPublic = map[string]bool{"authorized_keys": true, "authorized_keys2": true, "known_hosts": true, "known_hosts.old": true, "config": true, "environment": true}

// isSecret: files that usually hold secrets need the password again, and
// each read is audited. The app browser's patterns (.env, *.pem, *.key,
// Git's config) plus system ones.
func (s *Service) isSecret(p string) bool {
	if files.IsSecret(p) {
		return true
	}
	for _, f := range secretFiles {
		if p == f {
			return true
		}
	}
	base, dir := path.Base(p), path.Dir(p)
	if dir == "/etc/ssh" && strings.HasPrefix(base, "ssh_host_") && strings.HasSuffix(base, "_key") {
		return true
	}
	if path.Base(dir) == ".ssh" && !strings.HasSuffix(base, ".pub") && !sshPublic[base] {
		return true
	}
	if under(p, "/etc/ssl/private") {
		return true
	}
	st := s.stateDir()
	for _, d := range []string{st + "/file-backups", st + "/job-backups", st + "/dumps", st + "/backups"} {
		if under(p, d) {
			return true
		}
	}
	return false
}

// protectedTrees are system folders where a change needs its name typed
// and a recursive delete or chmod is never done.
var protectedTrees = []struct{ dir, why string }{
	{"/boot", "the kernel and boot loader live here; a mistake can stop the server from starting"},
	{"/etc/ssh", "SSH's settings and host keys: a mistake can lock everyone out of SSH"},
	{"/etc/sudoers.d", "who may use sudo: a mistake can take away every admin's sudo"},
	{"/etc/pam.d", "how logins are checked: a mistake can stop every login, the panel's included"},
	{"/usr", "the system's packages own it: change it with apt, not by hand"},
}

// protectedFiles are single system files with the same rule.
var protectedFiles = map[string]string{
	"/etc/sudoers": "who may use sudo: a mistake can take away every admin's sudo (visudo checks it; the panel can't)",
	"/etc/passwd":  "the list of accounts: a mistake can stop every login",
	"/etc/group":   "the list of groups: a mistake can take away admin rights",
	"/etc/shadow":  "every account's password: a mistake can stop every login",
	"/etc/gshadow": "group passwords",
	"/etc/fstab":   "which disks are mounted at boot: a mistake can stop the server from starting",
}

// unitDirs hold systemd unit files.
var unitDirs = []string{"/etc/systemd/system", "/lib/systemd/system", "/usr/lib/systemd/system"}

// protectedReason says why a change at p needs care, or "".
func protectedReason(p string) string {
	if p == "/" {
		return "the root of the whole file system"
	}
	if path.Dir(p) == "/" {
		return "a top-level folder of the system"
	}
	if why, ok := protectedFiles[p]; ok {
		return why
	}
	for _, t := range protectedTrees {
		if under(p, t.dir) {
			return t.why
		}
	}
	for _, d := range unitDirs {
		if path.Dir(p) == d && services.Guard(path.Base(p)) != protocol.ServiceUnitGuardNone {
			return "the unit file of a service that keeps the server reachable (" + path.Base(p) + ")"
		}
	}
	return ""
}

// holdsProtected reports whether a recursive change of p would reach a
// protected or Panel path (chmod -R /var reaches /var/lib/panel).
func (s *Service) holdsProtected(p string) bool {
	if protectedReason(p) != "" || s.panelOwn(p) || s.locked(p) {
		return true
	}
	roots := []string{"/etc/panel", "/opt/panel", s.stateDir(), "/run/panel", "/etc/sudoers", "/etc/passwd", "/etc/group", "/etc/shadow", "/etc/gshadow", "/etc/fstab"}
	for _, t := range protectedTrees {
		roots = append(roots, t.dir)
	}
	roots = append(roots, unitDirs...)
	for _, r := range roots {
		if under(r, p) {
			return true
		}
	}
	return false
}

// checkFor names the test a saved file must pass before it is kept.
func checkFor(p string) []string {
	if p == "/etc/ssh/sshd_config" || under(p, "/etc/ssh/sshd_config.d") {
		return []string{"/usr/sbin/sshd", "-t"}
	}
	if under(p, "/etc/nginx") {
		return []string{"/usr/sbin/nginx", "-t"}
	}
	return nil
}

func checkName(argv []string) string {
	if len(argv) == 0 {
		return ""
	}
	return path.Base(argv[0]) + " " + strings.Join(argv[1:], " ")
}

// confirmed reports whether the typed confirmation names p.
func confirmed(p, typed string) bool {
	return typed != "" && (typed == path.Base(p) || typed == p)
}

// appRoots hold app folders by convention (as the app browser has it).
var appRoots = []string{"/var/www", "/srv"}

// appFolderOf finds the app folder p is in, or "".
func (s *Service) appFolderOf(ctx context.Context, p string) string {
	for _, root := range appRoots {
		if strings.HasPrefix(p, root+"/") {
			rest := strings.TrimPrefix(p, root+"/")
			name, _, _ := strings.Cut(rest, "/")
			if name != "" && isDir(root+"/"+name) {
				return root + "/" + name
			}
		}
	}
	if s.AppFolders == nil {
		return ""
	}
	dirs, err := s.AppFolders(ctx)
	if err != nil {
		return ""
	}
	best := ""
	for _, d := range dirs {
		if under(p, d) && len(d) > len(best) && d != "/" {
			best = d
		}
	}
	return best
}

// privateTmpNote explains /tmp: the helper runs with systemd's PrivateTmp,
// so it sees its own /tmp, not the server's.
const privateTmpNote = "The panel's helper has its own private /tmp (a systemd sandbox setting), so this isn't the server's /tmp. Use the terminal to look in the real one."

func noteFor(real string) string {
	if real == "/tmp" || real == "/var/tmp" || strings.HasPrefix(real, "/tmp/") || strings.HasPrefix(real, "/var/tmp/") {
		return privateTmpNote
	}
	return ""
}
