package recipes

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"path"
	"slices"
	"sort"
	"strings"
)

// PanelUsersFile holds every per-account password choice the panel makes
// (PLAN.md 5.10.3). It sorts last among the drop-ins and ends with
// `Match all`: a Match block runs until the next Match or the end of the
// config, and Debian and Ubuntu include sshd_config.d/*.conf at the top of
// sshd_config, so a block left open could otherwise take over the main
// file's lines after the Include. OpenSSH also restores the Match state
// after each included file; the container test checks both on every
// supported distribution.
const PanelUsersFile = "/etc/ssh/sshd_config.d/99-panel-users.conf"

// sshUsersRecipe owns PanelUsersFile; its marker names it.
const sshUsersRecipe = "ssh-password-login"

// The per-account choices. Default leaves the account out of the file, so
// the server's own setting applies.
const (
	PasswordLoginDefault    = "default"
	PasswordLoginAllowed    = "allowed"
	PasswordLoginNotAllowed = "not-allowed"
)

// passwordLoginChoices are the values ssh.userPasswordAuth takes.
var passwordLoginChoices = []string{PasswordLoginDefault, PasswordLoginAllowed, PasswordLoginNotAllowed}

// SSHSettings is what `sshd -T` prints: lower-case keyword → values, one
// per line it printed (Port and HostKey repeat).
type SSHSettings map[string][]string

// Get is a keyword's first value, "" if sshd didn't print it.
func (s SSHSettings) Get(keyword string) string {
	if v := s[keyword]; len(v) > 0 {
		return v[0]
	}
	return ""
}

// ParseSSHDSettings reads `sshd -T` output.
func ParseSSHDSettings(out []byte) SSHSettings {
	s := SSHSettings{}
	sc := bufio.NewScanner(strings.NewReader(string(out)))
	for sc.Scan() {
		key, value, ok := strings.Cut(strings.TrimSpace(sc.Text()), " ")
		if !ok {
			continue
		}
		key = strings.ToLower(key)
		s[key] = append(s[key], strings.TrimSpace(value))
	}
	return s
}

// ParsePanelUsers reads the choices back from PanelUsersFile: the blocks
// the panel wrote, account → allowed or not-allowed.
func ParsePanelUsers(content string) map[string]string {
	out := map[string]string{}
	current := ""
	sc := bufio.NewScanner(strings.NewReader(content))
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) == 0 || strings.HasPrefix(f[0], "#") {
			continue
		}
		switch {
		case strings.EqualFold(f[0], "Match") && len(f) == 3 && strings.EqualFold(f[1], "User"):
			current = f[2]
		case strings.EqualFold(f[0], "Match"):
			current = ""
		case current != "" && strings.EqualFold(f[0], "PasswordAuthentication") && len(f) == 2:
			if strings.EqualFold(f[1], "yes") {
				out[current] = PasswordLoginAllowed
			} else {
				out[current] = PasswordLoginNotAllowed
			}
		}
	}
	return out
}

// RenderPanelUsers writes the blocks for every choice, accounts sorted,
// closed with `Match all`. "Not allowed" turns off keyboard-interactive
// login too: with PAM it asks for the same password.
func RenderPanelUsers(choices map[string]string) string {
	users := make([]string, 0, len(choices))
	for u := range choices {
		users = append(users, u)
	}
	sort.Strings(users)
	var b strings.Builder
	b.WriteString("# Password login per account (Server setup › Access › SSH access).\n")
	b.WriteString("# Each Match block ends at the next Match; Match all closes the last one.\n")
	for _, u := range users {
		fmt.Fprintf(&b, "Match User %s\n", u)
		if choices[u] == PasswordLoginAllowed {
			b.WriteString("    PasswordAuthentication yes\n")
			continue
		}
		b.WriteString("    PasswordAuthentication no\n")
		b.WriteString("    KbdInteractiveAuthentication no\n")
	}
	b.WriteString("Match all\n")
	return b.String()
}

// MatchBlock is a Match block found in sshd's configuration.
type MatchBlock struct {
	File     string
	Criteria string
	// SetsPassword: the block sets PasswordAuthentication.
	SetsPassword bool
	// Users are the patterns of a `Match User` block; nil for other kinds.
	Users []string
	// ByPlace: the block depends on where the connection comes from
	// (Address, Host, LocalAddress, LocalPort, RDomain).
	ByPlace bool
}

// MayMatch reports whether the block could apply to user. Blocks that
// depend on other things (groups, addresses) may.
func (m MatchBlock) MayMatch(user string) bool {
	if m.Users == nil {
		return true
	}
	matched := false
	for _, p := range m.Users {
		negate := strings.HasPrefix(p, "!")
		if ok, _ := path.Match(strings.TrimPrefix(p, "!"), user); ok {
			if negate {
				return false
			}
			matched = true
		}
	}
	return matched
}

// maxSSHIncludes bounds the Include files read, so a loop of includes or
// a huge glob can't make the probe run away.
const maxSSHIncludes = 64

// ReadMatchBlocks walks sshd's configuration in the order sshd reads it
// (the main file, each Include where it stands) and lists the Match
// blocks. Only the plain `Include <dir>/<glob>` form is followed.
func ReadMatchBlocks(ctx context.Context, probe Prober) ([]MatchBlock, error) {
	var out []MatchBlock
	seen := 0
	var walk func(file string, depth int) error
	walk = func(file string, depth int) error {
		seen++
		if seen > maxSSHIncludes || depth > 4 {
			return nil
		}
		content, _, exists, err := probe.ReadFile(ctx, file)
		if err != nil || !exists {
			return err
		}
		var current *MatchBlock
		sc := bufio.NewScanner(strings.NewReader(string(content)))
		for sc.Scan() {
			f := strings.Fields(sc.Text())
			if len(f) == 0 || strings.HasPrefix(f[0], "#") {
				continue
			}
			switch strings.ToLower(f[0]) {
			case "include":
				for _, pattern := range f[1:] {
					if !strings.HasPrefix(pattern, "/") {
						pattern = "/etc/ssh/" + pattern
					}
					dir, glob := path.Split(pattern)
					names, err := probe.ListDir(ctx, strings.TrimSuffix(dir, "/"))
					if err != nil {
						return err
					}
					sort.Strings(names)
					for _, n := range names {
						if ok, _ := path.Match(glob, n); ok {
							if err := walk(dir+n, depth+1); err != nil {
								return err
							}
						}
					}
				}
			case "match":
				out = append(out, parseMatchLine(file, f[1:]))
				current = &out[len(out)-1]
			case "passwordauthentication":
				if current != nil {
					current.SetsPassword = true
				}
			}
		}
		return nil
	}
	if err := walk("/etc/ssh/sshd_config", 0); err != nil {
		return nil, err
	}
	return out, nil
}

func parseMatchLine(file string, args []string) MatchBlock {
	m := MatchBlock{File: file, Criteria: strings.Join(args, " ")}
	isUser := len(args) == 2 && strings.EqualFold(args[0], "User")
	if isUser {
		m.Users = strings.Split(args[1], ",")
	}
	for i := 0; i < len(args); i += 2 {
		switch strings.ToLower(args[i]) {
		case "address", "host", "localaddress", "localport", "rdomain":
			m.ByPlace = true
		}
	}
	return m
}

// WinningRule names a Match block read before the panel's file that sets
// PasswordAuthentication and could apply to user: sshd keeps the first
// value a matching block gives, so that block wins over the panel's.
// "" when there is none.
func WinningRule(blocks []MatchBlock, user string) string {
	for _, b := range blocks {
		if b.File == PanelUsersFile {
			return ""
		}
		if b.SetsPassword && b.MayMatch(user) {
			return fmt.Sprintf("%s (Match %s)", b.File, b.Criteria)
		}
	}
	return ""
}

// DependsOnPlace reports Match blocks that depend on where the connection
// comes from: then the answer for an account can differ by address.
func DependsOnPlace(blocks []MatchBlock) bool {
	return slices.ContainsFunc(blocks, func(b MatchBlock) bool { return b.ByPlace })
}

// sshdRunDir is sshd's privilege separation folder. ssh.service creates it
// at start, so on socket-activated SSH (Ubuntu 24.04+) it is missing until
// the first connection after a boot, and `sshd -t` fails without it.
const sshdRunDir = "/run/sshd"

// checkSSHConfig runs `sshd -t` so broken settings are never loaded.
func (a *Applier) checkSSHConfig(ctx context.Context, out io.Writer) error {
	if err := a.Exec.MakeDir(sshdRunDir, 0o755, ""); err != nil {
		return err
	}
	if err := a.Exec.Run(ctx, []string{sshdBin, "-t"}, out); err != nil {
		return fmt.Errorf("sshd -t rejected the settings: %w", err)
	}
	return nil
}
