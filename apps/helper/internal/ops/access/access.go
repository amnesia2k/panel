// Package access changes who may reach the panel: access.ip_allowlist and
// auth.allow_root in the panel's config file. The file is root's (the API
// only reads it), so the write happens here; the API then swaps its
// in-memory copy.
package access

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/BurntSushi/toml"

	"panel/helper/internal/audit"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// maxEntries matches the schema: an allowlist longer than this is a job
// for the firewall, not for every request's hook.
const maxEntries = 64

// Service implements access.allowlistSet and access.rootLogin.
type Service struct {
	ConfigPath string
	Record     func(audit.Event)
	// SetAllowRoot puts the new root policy in force in the login check.
	SetAllowRoot func(allow bool)
	// EndSessionsOf logs out every panel session of an account.
	EndSessionsOf func(user string) int
	// LoginAdmins lists the admin accounts besides root that can log in to
	// the panel: in an admin group, with a usable password.
	LoginAdmins func(ctx context.Context) ([]string, error)
}

// Register adds the access methods.
func (s *Service) Register(srv *rpc.Server) {
	rpc.Register(srv, protocol.MethodAccessAllowlistSet, s.set)
	rpc.Register(srv, protocol.MethodAccessRootLogin, s.rootLogin)
}

// rootLogin turns root login to the panel on or off. Off is refused
// unless another admin can log in, since nobody could reach the panel's
// admin pages afterwards, and it ends root's open sessions so the change
// takes effect now, not when they expire.
func (s *Service) rootLogin(ctx context.Context, c rpc.Caller, p protocol.AccessRootLoginParams) (protocol.AccessRootLoginResult, error) {
	if !p.Allow {
		admins, err := s.LoginAdmins(ctx)
		if err != nil {
			return protocol.AccessRootLoginResult{}, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't read the server's accounts: %v", err)
		}
		if len(admins) == 0 {
			return protocol.AccessRootLoginResult{}, rpc.Errorf(protocol.RpcErrorCodeConflict,
				"No other admin account can log in to the panel yet (one in the sudo group, with a password), so turning root off would lock everyone out of these settings. Create one first (Server setup › Admin user).")
		}
	}
	if err := s.rewrite(func(old string) (string, error) { return SetAllowRoot(old, p.Allow) }); err != nil {
		s.Record(audit.Event{Action: "access.rootLogin", User: c.User, Detail: err.Error()})
		return protocol.AccessRootLoginResult{}, err
	}
	s.SetAllowRoot(p.Allow)
	out := protocol.AccessRootLoginResult{AllowRoot: p.Allow}
	detail := "allow_root = true: root may log in to the panel"
	if !p.Allow {
		out.EndedSessions = s.EndSessionsOf(rootUser)
		detail = fmt.Sprintf("allow_root = false: root may not log in to the panel; %d root session(s) ended", out.EndedSessions)
	}
	s.Record(audit.Event{Action: "access.rootLogin", User: c.User, OK: true, Detail: detail})
	return out, nil
}

// rootUser is the account allow_root is about.
const rootUser = "root"

func (s *Service) set(_ context.Context, c rpc.Caller, p protocol.AccessAllowlistSetParams) (protocol.AccessAllowlistSetResult, error) {
	entries, err := Normalize(p.Entries)
	if err != nil {
		return protocol.AccessAllowlistSetResult{}, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%v", err)
	}
	if err := CheckLockout(entries, p.RemoteIp); err != nil {
		return protocol.AccessAllowlistSetResult{}, rpc.Errorf(protocol.RpcErrorCodeConflict, "%v", err)
	}
	if err := s.rewrite(func(old string) (string, error) { return SetAllowlist(old, entries) }); err != nil {
		s.Record(audit.Event{Action: "access.allowlistSet", User: c.User, RemoteIP: p.RemoteIp, Detail: err.Error()})
		return protocol.AccessAllowlistSetResult{}, err
	}
	s.Record(audit.Event{Action: "access.allowlistSet", User: c.User, RemoteIP: p.RemoteIp, OK: true, Detail: describe(entries)})
	return protocol.AccessAllowlistSetResult{Entries: entries}, nil
}

func describe(entries []string) string {
	if len(entries) == 0 {
		return "allowlist cleared: every address may connect"
	}
	return "allowlist: " + strings.Join(entries, ", ")
}

// Normalize checks each entry is an IP or CIDR and writes it the canonical
// way (203.0.113.0/24, 2001:db8::/32), without duplicates.
func Normalize(raw []string) ([]string, error) {
	if len(raw) > maxEntries {
		return nil, fmt.Errorf("at most %d entries", maxEntries)
	}
	out := []string{}
	for _, entry := range raw {
		entry = strings.TrimSpace(entry)
		var canon string
		if strings.Contains(entry, "/") {
			prefix, err := netip.ParsePrefix(entry)
			if err != nil {
				return nil, fmt.Errorf("%q is not an IP address or CIDR range", entry)
			}
			canon = prefix.Masked().String()
		} else {
			addr, err := netip.ParseAddr(entry)
			if err != nil || addr.Zone() != "" {
				return nil, fmt.Errorf("%q is not an IP address or CIDR range", entry)
			}
			canon = addr.Unmap().String()
		}
		if !slices.Contains(out, canon) {
			out = append(out, canon)
		}
	}
	return out, nil
}

// CheckLockout refuses a non-empty list that leaves out the address the
// change comes from: saving it would shut the person out of the page
// they'd need to undo it.
func CheckLockout(entries []string, remoteIP string) error {
	if len(entries) == 0 {
		return nil
	}
	addr, err := netip.ParseAddr(remoteIP)
	if err != nil {
		return fmt.Errorf("can't tell your address (%q), so the list can't be checked", remoteIP)
	}
	addr = addr.Unmap()
	for _, entry := range entries {
		if prefix, err := netip.ParsePrefix(entry); err == nil {
			if prefix.Contains(addr) {
				return nil
			}
			continue
		}
		if a, err := netip.ParseAddr(entry); err == nil && a == addr {
			return nil
		}
	}
	return fmt.Errorf("your address %s isn't in the list; saving it would lock you out. Add it, or a range that holds it", addr)
}

// rewrite replaces the config file with edit's result, atomically and
// with the same mode and owner, so the API can still read it.
func (s *Service) rewrite(edit func(old string) (string, error)) error {
	info, err := os.Stat(s.ConfigPath)
	if err != nil {
		return fmt.Errorf("read the panel config: %w", err)
	}
	old, err := os.ReadFile(s.ConfigPath)
	if err != nil {
		return err
	}
	updated, err := edit(string(old))
	if err != nil {
		return err
	}
	dir := filepath.Dir(s.ConfigPath)
	tmp, err := os.CreateTemp(dir, ".config.toml-*")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(tmp.Name()) }()
	if _, err := tmp.WriteString(updated); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Chmod(tmp.Name(), info.Mode().Perm()); err != nil {
		return err
	}
	if err := copyOwner(tmp.Name(), info); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), s.ConfigPath)
}

var (
	tableHeader = regexp.MustCompile(`^\s*\[[^\]]+\]\s*(#.*)?$`)
	accessTable = regexp.MustCompile(`^\s*\[\s*access\s*\]\s*(#.*)?$`)
	allowKey    = regexp.MustCompile(`^\s*ip_allowlist\s*=`)
	authTable   = regexp.MustCompile(`^\s*\[\s*auth\s*\]\s*(#.*)?$`)
	rootKey     = regexp.MustCompile(`^\s*allow_root\s*=`)
)

// SetAllowRoot rewrites only the allow_root line of [auth], keeping every
// comment and other setting, like SetAllowlist. A missing line is added
// under [auth] (or a new [auth] at the end); the result is parsed back.
func SetAllowRoot(content string, allow bool) (string, error) {
	line := "allow_root = " + strconv.FormatBool(allow)
	lines := strings.Split(content, "\n")
	inAuth, header, replaced := false, -1, false
	var out []string
	for _, l := range lines {
		if tableHeader.MatchString(l) {
			if inAuth && !replaced {
				out = insertAfter(out, header, line)
				replaced = true
			}
			inAuth = authTable.MatchString(l)
			if inAuth {
				header = len(out)
			}
		}
		if inAuth && !replaced && rootKey.MatchString(l) {
			out = append(out, line)
			replaced = true
			continue
		}
		out = append(out, l)
	}
	if !replaced {
		if inAuth {
			out = insertAfter(out, header, line)
		} else {
			for len(out) > 0 && out[len(out)-1] == "" {
				out = out[:len(out)-1]
			}
			out = append(out, "", "[auth]", line, "")
		}
	}
	result := strings.Join(out, "\n")
	var check struct {
		Auth struct {
			AllowRoot *bool `toml:"allow_root"`
		} `toml:"auth"`
	}
	if _, err := toml.Decode(result, &check); err != nil {
		return "", fmt.Errorf("the panel config couldn't be edited safely: %w", err)
	}
	if check.Auth.AllowRoot == nil || *check.Auth.AllowRoot != allow {
		return "", errors.New("the panel config couldn't be edited safely: allow_root doesn't read back as written")
	}
	return result, nil
}

// SetAllowlist rewrites only the ip_allowlist line of [access] (an array
// over several lines included), keeping every comment and other setting.
// The result is parsed back, so a file this can't edit safely is refused
// rather than written.
func SetAllowlist(content string, entries []string) (string, error) {
	quoted := make([]string, len(entries))
	for i, e := range entries {
		quoted[i] = strconv.Quote(e)
	}
	line := "ip_allowlist = [" + strings.Join(quoted, ", ") + "]"

	lines := strings.Split(content, "\n")
	inAccess, header := false, -1
	var out []string
	replaced := false
	for i := 0; i < len(lines); i++ {
		l := lines[i]
		if tableHeader.MatchString(l) {
			if inAccess && !replaced {
				out = insertAfter(out, header, line)
				replaced = true
			}
			inAccess = accessTable.MatchString(l)
			if inAccess {
				header = len(out)
			}
		}
		if inAccess && !replaced && allowKey.MatchString(l) {
			// Skip the rest of a multi-line array.
			depth := strings.Count(l, "[") - strings.Count(l, "]")
			for depth > 0 && i+1 < len(lines) {
				i++
				depth += strings.Count(lines[i], "[") - strings.Count(lines[i], "]")
			}
			out = append(out, line)
			replaced = true
			continue
		}
		out = append(out, l)
	}
	if !replaced {
		if inAccess {
			out = insertAfter(out, header, line)
		} else {
			for len(out) > 0 && out[len(out)-1] == "" {
				out = out[:len(out)-1]
			}
			out = append(out, "", "[access]", line, "")
		}
	}
	result := strings.Join(out, "\n")

	var check struct {
		Access struct {
			IPAllowlist []string `toml:"ip_allowlist"`
		} `toml:"access"`
	}
	if _, err := toml.Decode(result, &check); err != nil {
		return "", fmt.Errorf("the panel config couldn't be edited safely: %w", err)
	}
	if !slices.Equal(check.Access.IPAllowlist, entries) && !(len(entries) == 0 && len(check.Access.IPAllowlist) == 0) {
		return "", fmt.Errorf("the panel config couldn't be edited safely: ip_allowlist reads back as %v", check.Access.IPAllowlist)
	}
	return result, nil
}

func insertAfter(lines []string, i int, line string) []string {
	return slices.Insert(lines, i+1, line)
}

// Accounts is what LoginAdmins reads: recipes.SystemProber in the helper.
type Accounts interface {
	AdminUsers(ctx context.Context) ([]string, error)
	PasswordUsable(ctx context.Context, user string) (bool, error)
}

// LoginAdmins lists the admins besides root who can log in to the panel:
// in an admin group and with a usable password (the panel logs in with
// passwords, so a key-only sudoer like Ubuntu's "ubuntu" can't).
func LoginAdmins(ctx context.Context, a Accounts) ([]string, error) {
	admins, err := a.AdminUsers(ctx)
	if err != nil {
		return nil, err
	}
	var out []string
	for _, u := range admins {
		ok, err := a.PasswordUsable(ctx, u)
		if err != nil {
			return nil, err
		}
		if ok {
			out = append(out, u)
		}
	}
	return out, nil
}
