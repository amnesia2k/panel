// Package sshaccess implements the ssh.* methods: an account's SSH keys
// with their fingerprints and last use, password login in force for each
// account (from sshd -T -C), and the check that a key has logged in. They
// only read; changes go through the ssh-key-* and ssh-password-login
// recipes, which preview, ask for the password again and can be undone.
package sshaccess

import (
	"context"
	"errors"
	"slices"
	"strconv"
	"strings"
	"time"

	"panel/helper/internal/execx"
	"panel/helper/internal/protocol"
	"panel/helper/internal/recipes"
	"panel/helper/internal/rpc"
)

// Service reads SSH access through the recipes' prober.
type Service struct {
	Probe recipes.Prober
	Now   func() time.Time
}

// Register adds the methods.
func (s *Service) Register(srv *rpc.Server) {
	rpc.Register(srv, protocol.MethodSshKeys, s.Keys)
	rpc.Register(srv, protocol.MethodSshAccess, s.Access)
	rpc.Register(srv, protocol.MethodSshKeyLoginCheck, s.KeyLoginCheck)
}

// keyLoginWindow is how far back "Check my login" looks when it isn't
// told when the key was added.
const keyLoginWindow = 7 * 24 * time.Hour

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

// mayRead lets anyone read their own account and an admin any account.
func mayRead(c rpc.Caller, user string) error {
	if c.Role == protocol.RoleAdmin || c.User == user {
		return nil
	}
	return rpc.Errorf(protocol.RpcErrorCodeForbidden, "Only an admin can see another account's SSH access.")
}

// person checks the name and finds the account's home folder.
func (s *Service) person(ctx context.Context, user string) (string, error) {
	if !recipes.ValidUsername(user) {
		return "", rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%q isn't an account name.", user)
	}
	info, err := s.Probe.User(ctx, user)
	if err != nil {
		return "", rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't read the account: %v", err)
	}
	if !info.Exists {
		return "", rpc.Errorf(protocol.RpcErrorCodeNotFound, "There is no user named %s.", user)
	}
	if info.System {
		return "", rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%s is a system account. Choose a person's account.", user)
	}
	return info.Home, nil
}

func (s *Service) authorizedKeys(ctx context.Context, home string) (string, []recipes.AuthorizedKey, error) {
	path := strings.TrimRight(home, "/") + "/.ssh/authorized_keys"
	if home == "" || !strings.HasPrefix(home, "/") {
		return path, nil, nil
	}
	content, _, _, err := s.Probe.ReadFile(ctx, path)
	if err != nil {
		return path, nil, err
	}
	return path, recipes.ParseAuthorizedKeys(string(content)), nil
}

// Keys lists an account's keys.
func (s *Service) Keys(ctx context.Context, c rpc.Caller, p protocol.SshKeysParams) (protocol.SshKeysResult, error) {
	out := protocol.SshKeysResult{User: p.User, Keys: []protocol.SshKey{}}
	if err := mayRead(c, p.User); err != nil {
		return out, err
	}
	home, err := s.person(ctx, p.User)
	if err != nil {
		return out, err
	}
	path, keys, err := s.authorizedKeys(ctx, home)
	out.Path = path
	if err != nil {
		return out, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't read %s: %v", path, err)
	}
	added, err := s.Probe.PanelAddedKeys(ctx, p.User)
	if err != nil {
		return out, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't read the change journal: %v", err)
	}
	// As far back as the journal goes. A slow journal only loses "last
	// used", never the list.
	logins, err := s.Probe.KeyLoginsOf(ctx, p.User, time.Time{})
	if err != nil && !errors.Is(err, execx.ErrTimedOut) {
		return out, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't read the SSH logins: %v", err)
	}
	for _, k := range keys {
		key := protocol.SshKey{Type: k.Type, Comment: k.Comment, Fingerprint: k.Fingerprint, Options: k.Options,
			AddedByPanel: slices.Contains(added, k.ID)}
		if l, ok := newest(logins, k.Fingerprint, time.Time{}); ok {
			key.LastUsedAt, key.LastUsedFrom = timePtr(l.At), strPtr(l.From)
		}
		out.Keys = append(out.Keys, key)
	}
	return out, nil
}

// newest is the latest login with fingerprint after since.
func newest(logins []recipes.KeyLogin, fingerprint string, since time.Time) (recipes.KeyLogin, bool) {
	for i := len(logins) - 1; i >= 0; i-- {
		l := logins[i]
		if l.Fingerprint == fingerprint && (since.IsZero() || l.At.IsZero() || !l.At.Before(since)) {
			return l, true
		}
	}
	return recipes.KeyLogin{}, false
}

func timePtr(t time.Time) *time.Time {
	if t.IsZero() {
		return nil
	}
	return &t
}

func strPtr(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// KeyLoginCheck looks for a login with this key since it was added: the
// "Check my login" button. One look, not a live wait.
func (s *Service) KeyLoginCheck(ctx context.Context, c rpc.Caller, p protocol.SshKeyLoginCheckParams) (protocol.SshKeyLoginCheckResult, error) {
	out := protocol.SshKeyLoginCheckResult{}
	if err := mayRead(c, p.User); err != nil {
		return out, err
	}
	if _, err := s.person(ctx, p.User); err != nil {
		return out, err
	}
	if !recipes.ValidFingerprint(p.Fingerprint) {
		return out, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "That isn't a key fingerprint (SHA256: and 43 characters).")
	}
	since := s.now().Add(-keyLoginWindow)
	if p.Since != nil {
		since = *p.Since
	}
	logins, err := s.Probe.KeyLoginsOf(ctx, p.User, since)
	if errors.Is(err, execx.ErrTimedOut) {
		return out, rpc.Errorf(protocol.RpcErrorCodeTimeout, "Reading the SSH logins took too long. Try again in a moment.")
	}
	if err != nil {
		return out, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't read the SSH logins: %v", err)
	}
	if l, ok := newest(logins, p.Fingerprint, since); ok {
		out.Found, out.At, out.From = true, timePtr(l.At), strPtr(l.From)
	}
	return out, nil
}

// Access is password login per account, as sshd decides it.
func (s *Service) Access(ctx context.Context, c rpc.Caller, _ rpc.NoParams) (protocol.SshAccessResult, error) {
	out := protocol.SshAccessResult{Ports: []int{}, HostKeys: []protocol.SshHostKey{}, Accounts: []protocol.SshAccount{}}
	global, err := s.Probe.SSHEffective(ctx, "")
	if errors.Is(err, recipes.ErrNoSSHD) {
		return out, nil
	}
	if err != nil {
		return out, internal(err)
	}
	out.Installed = true
	out.ServerDefault = global.Get("passwordauthentication") == "yes"
	for _, p := range global["port"] {
		if n, err := strconv.Atoi(p); err == nil {
			out.Ports = append(out.Ports, n)
		}
	}
	for _, path := range global["hostkey"] {
		pub, _, exists, err := s.Probe.ReadFile(ctx, path+".pub")
		if err != nil || !exists {
			continue
		}
		if fp := recipes.KeyLineFingerprint(string(pub)); fp != "" {
			kind, _, _ := strings.Cut(recipes.KeyID(string(pub)), " ")
			out.HostKeys = append(out.HostKeys, protocol.SshHostKey{Type: kind, Fingerprint: fp})
		}
	}
	blocks, err := recipes.ReadMatchBlocks(ctx, s.Probe)
	if err != nil {
		return out, internal(err)
	}
	out.DependsOnAddress = recipes.DependsOnPlace(blocks)
	file, _, _, err := s.Probe.ReadFile(ctx, recipes.PanelUsersFile)
	if err != nil {
		return out, internal(err)
	}
	choices := recipes.ParsePanelUsers(string(file))
	people, err := s.Probe.People(ctx)
	if err != nil {
		return out, internal(err)
	}
	for _, person := range people {
		if c.Role != protocol.RoleAdmin && person.Name != c.User {
			continue
		}
		account, err := s.account(ctx, person, choices, blocks)
		if err != nil {
			return out, internal(err)
		}
		out.Accounts = append(out.Accounts, account)
	}
	return out, nil
}

func (s *Service) account(ctx context.Context, person recipes.Person, choices map[string]string, blocks []recipes.MatchBlock) (protocol.SshAccount, error) {
	a := protocol.SshAccount{User: person.Name, Admin: person.Admin, Choice: protocol.SshPasswordChoiceDefault}
	if c := choices[person.Name]; c != "" {
		a.Choice = protocol.SshPasswordChoice(c)
	}
	eff, err := s.Probe.SSHEffective(ctx, person.Name)
	if err != nil {
		return a, err
	}
	a.PasswordLogin = eff.Get("passwordauthentication") == "yes"
	a.OtherRule = strPtr(recipes.WinningRule(blocks, person.Name))
	if a.PasswordUsable, err = s.Probe.PasswordUsable(ctx, person.Name); err != nil {
		return a, err
	}
	info, err := s.Probe.User(ctx, person.Name)
	if err != nil {
		return a, err
	}
	_, keys, err := s.authorizedKeys(ctx, info.Home)
	a.Keys = len(keys)
	return a, err
}

func internal(err error) error {
	return rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't read the SSH settings: %v", err)
}
