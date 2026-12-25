// Package access changes who may reach the panel: access.ip_allowlist in
// the panel's config file. The file is root's (the API only reads it), so
// the write happens here; the API then swaps its in-memory list.
package access

import (
	"context"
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

// Service implements access.allowlistSet.
type Service struct {
	ConfigPath string
	Record     func(audit.Event)
}

// Register adds the access methods.
func (s *Service) Register(srv *rpc.Server) {
	rpc.Register(srv, protocol.MethodAccessAllowlistSet, s.set)
}

func (s *Service) set(_ context.Context, c rpc.Caller, p protocol.AccessAllowlistSetParams) (protocol.AccessAllowlistSetResult, error) {
	entries, err := Normalize(p.Entries)
	if err != nil {
		return protocol.AccessAllowlistSetResult{}, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%v", err)
	}
	if err := CheckLockout(entries, p.RemoteIp); err != nil {
		return protocol.AccessAllowlistSetResult{}, rpc.Errorf(protocol.RpcErrorCodeConflict, "%v", err)
	}
	if err := s.write(entries); err != nil {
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

func (s *Service) write(entries []string) error {
	info, err := os.Stat(s.ConfigPath)
	if err != nil {
		return fmt.Errorf("read the panel config: %w", err)
	}
	old, err := os.ReadFile(s.ConfigPath)
	if err != nil {
		return err
	}
	updated, err := SetAllowlist(string(old), entries)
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
)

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
