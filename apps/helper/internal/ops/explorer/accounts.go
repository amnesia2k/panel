package explorer

import (
	"bufio"
	"context"
	"io"
	"math"
	"os"
	"sort"
	"strconv"
	"strings"

	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// Accounts lists the server's users (with their homes, so the page can
// resolve ~ and ~user the way bash does) and groups (for chown), and the
// upload limits.
func (s *Service) Accounts(_ context.Context, c rpc.Caller, _ rpc.NoParams) (protocol.FilesAccountsResult, error) {
	out := protocol.FilesAccountsResult{Users: []protocol.FilesAccount{}, Groups: []protocol.FilesAccountsResultGroupsElem{}}
	me, err := s.lookup(c.User)
	if err != nil {
		return out, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't look up your account: %v", err)
	}
	uid, ok := idInt(uint64(me.UID))
	if !ok {
		return out, rpc.Errorf(protocol.RpcErrorCodeInternal, "Your account's uid, %d, is past what the panel handles.", me.UID)
	}
	out.Me = protocol.FilesAccount{Name: me.Name, Uid: uid, Home: me.Home}
	if f, err := os.Open("/etc/passwd"); err == nil {
		out.Users = parsePasswd(f)
		_ = f.Close()
	}
	if f, err := os.Open("/etc/group"); err == nil {
		out.Groups = parseGroup(f)
		_ = f.Close()
	}
	out.UploadMaxBytes, out.UploadKeepFreeBytes = int(s.uploadMax()), int(s.keepFree())
	return out, nil
}

// idInt converts a uid or gid for the protocol's int fields. One past
// MaxInt32 would wrap negative on a 32-bit build, so it is left out
// instead; useradd never hands such ids out.
func idInt(id uint64) (int, bool) {
	if id > math.MaxInt32 {
		return 0, false
	}
	return int(id), true
}

// maxAccounts caps the lists: a server joined to a directory can have many.
const maxAccounts = 5000

// parsePasswd reads name:x:uid:gid:gecos:home:shell lines.
func parsePasswd(r io.Reader) []protocol.FilesAccount {
	out := []protocol.FilesAccount{}
	sc := bufio.NewScanner(r)
	for sc.Scan() && len(out) < maxAccounts {
		f := strings.Split(sc.Text(), ":")
		if len(f) < 7 || strings.HasPrefix(f[0], "#") || f[0] == "" {
			continue
		}
		parsed, err := strconv.ParseUint(f[2], 10, 32)
		if err != nil {
			continue
		}
		uid, ok := idInt(parsed)
		if !ok {
			continue
		}
		out = append(out, protocol.FilesAccount{Name: f[0], Uid: uid, Home: f[5]})
	}
	sort.Slice(out, func(a, b int) bool { return out[a].Name < out[b].Name })
	return out
}

// parseGroup reads name:x:gid:members lines.
func parseGroup(r io.Reader) []protocol.FilesAccountsResultGroupsElem {
	out := []protocol.FilesAccountsResultGroupsElem{}
	sc := bufio.NewScanner(r)
	for sc.Scan() && len(out) < maxAccounts {
		f := strings.Split(sc.Text(), ":")
		if len(f) < 3 || strings.HasPrefix(f[0], "#") || f[0] == "" {
			continue
		}
		parsed, err := strconv.ParseUint(f[2], 10, 32)
		if err != nil {
			continue
		}
		gid, ok := idInt(parsed)
		if !ok {
			continue
		}
		out = append(out, protocol.FilesAccountsResultGroupsElem{Name: f[0], Gid: gid})
	}
	sort.Slice(out, func(a, b int) bool { return out[a].Name < out[b].Name })
	return out
}

func (s *Service) uploadMax() int64 {
	if s.UploadMax > 0 {
		return s.UploadMax
	}
	return DefaultUploadMax
}

// keepFree is taken as set: 0 is a valid setting (keep nothing free), and
// main always passes the config's value, which defaults to 1 GB.
func (s *Service) keepFree() int64 {
	return max(s.KeepFree, 0)
}
