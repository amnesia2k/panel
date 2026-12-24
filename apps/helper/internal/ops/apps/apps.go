// Package apps implements the apps.*, git.* and system.ports methods: Git
// access for an app (its deploy key, the host's key, an access test), a
// look at a repository to fill the app form, and everything about a
// deployed app that isn't a deploy: its status, logs, start and stop, its
// .env, and the webhook that deploys it on a push. Deploying and deleting
// are the app and app-remove recipes, run as jobs.
package apps

import (
	"context"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"time"

	"panel/helper/internal/jobs"
	"panel/helper/internal/protocol"
	"panel/helper/internal/recipes"
	"panel/helper/internal/rpc"
)

// Service reads the machine through Probe and changes it through executors
// made per action.
type Service struct {
	Probe   recipes.Prober
	Catalog *recipes.Catalog
	Jobs    *jobs.Runner
	// NewExecutor makes an executor for one action outside a job; its
	// name labels the transient units.
	NewExecutor func(name string) recipes.Executor
	// StateDir holds .env backups (root-only).
	StateDir string
	Now      func() time.Time
}

// Register adds the methods.
func (s *Service) Register(srv *rpc.Server) {
	rpc.Register(srv, protocol.MethodSystemPorts, s.Ports)
	rpc.Register(srv, protocol.MethodGitHostKey, s.HostKey)
	rpc.Register(srv, protocol.MethodGitKey, s.Key)
	rpc.Register(srv, protocol.MethodGitAccess, s.Access)
	rpc.Register(srv, protocol.MethodAppsInspect, s.Inspect)
	rpc.Register(srv, protocol.MethodAppsList, s.List)
	rpc.Register(srv, protocol.MethodAppsOthers, s.Others)
	rpc.Register(srv, protocol.MethodAppsAccounts, s.Accounts)
	rpc.Register(srv, protocol.MethodAppsLogs, s.Logs)
	rpc.Register(srv, protocol.MethodAppsControl, s.Control)
	rpc.Register(srv, protocol.MethodAppsEnvGet, s.EnvGet)
	rpc.Register(srv, protocol.MethodAppsEnvSet, s.EnvSet)
	rpc.Register(srv, protocol.MethodAppsHook, s.Hook)
	rpc.Register(srv, protocol.MethodAppsWebhook, s.Webhook)
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

func badRequest(format string, args ...any) error {
	return rpc.Errorf(protocol.RpcErrorCodeBadRequest, format, args...)
}

func internal(what string, err error) error {
	return rpc.Errorf(protocol.RpcErrorCodeInternal, "%s: %v", what, err)
}

// Ports lists what listens on this server, for picking an app's port.
func (s *Service) Ports(ctx context.Context, _ rpc.Caller, _ rpc.NoParams) (protocol.SystemPortsResult, error) {
	ports, err := s.Probe.Listening(ctx)
	if err != nil {
		return protocol.SystemPortsResult{}, internal("Couldn't list listening ports", err)
	}
	out := protocol.SystemPortsResult{Ports: []protocol.ListeningPort{}}
	for _, p := range ports {
		out.Ports = append(out.Ports, protocol.ListeningPort{Port: p.Port, Address: p.Address, Program: p.Program})
	}
	return out, nil
}

// account resolves a person's account and home folder.
func (s *Service) account(ctx context.Context, name string) (string, error) {
	info, err := s.Probe.User(ctx, name)
	if err != nil {
		return "", internal("Couldn't read the account", err)
	}
	if !info.Exists {
		return "", badRequest("There is no user named %s.", name)
	}
	if info.System {
		return "", badRequest("%s is a system account; apps run as a person's account (not root).", name)
	}
	return strings.TrimRight(info.Home, "/"), nil
}

func parseRepo(raw string) (recipes.Repo, error) {
	r, err := recipes.ParseRepo(raw)
	if err != nil {
		return r, badRequest("Repository %s.", err.Error())
	}
	return r, nil
}

func checkSlug(name string) error {
	in := recipes.Input{Name: "name", Label: "App name", Type: recipes.InputSlug}
	if _, err := in.Coerce(name); err != nil {
		return badRequest("App name %s.", err.Error())
	}
	return nil
}

// sshKeygen and sshKeyscan read keys; they run as the app's account.
const (
	sshKeygen  = "/usr/bin/ssh-keygen"
	sshKeyscan = "/usr/bin/ssh-keyscan"
	bashBin    = "/bin/bash"
	catBin     = "/usr/bin/cat"
)

// keyscanTimeout is ssh-keyscan's wait for a host, in seconds.
const keyscanTimeout = "10"

// HostKey says whether the repository's host needs confirming, and if so
// what it presents, so the person can compare it with what the host
// publishes before trusting it.
func (s *Service) HostKey(ctx context.Context, _ rpc.Caller, p protocol.GitHostKeyParams) (protocol.GitHostKeyResult, error) {
	repo, err := parseRepo(p.Repo)
	if err != nil {
		return protocol.GitHostKeyResult{}, err
	}
	out := protocol.GitHostKeyResult{Host: repo.KnownHostsName(), Keys: []protocol.GitHostKey{}}
	if !repo.SSH || repo.PinnedHostKey() != "" {
		out.Pinned = true
		return out, nil
	}
	home, err := s.account(ctx, p.User)
	if err != nil {
		return out, err
	}
	if out.Trusted, err = s.knownHost(ctx, p.User, home, repo); err != nil {
		return out, err
	}
	if out.Trusted {
		return out, nil
	}
	keys, err := s.scan(ctx, p.User, repo)
	if err != nil {
		return out, err
	}
	for _, k := range keys {
		out.Keys = append(out.Keys, protocol.GitHostKey{Type: k.kind, Fingerprint: k.fingerprint})
	}
	return out, nil
}

type hostKey struct{ line, kind, fingerprint string }

// scan asks the host for its keys.
func (s *Service) scan(ctx context.Context, user string, repo recipes.Repo) ([]hostKey, error) {
	argv := []string{sshKeyscan, "-T", keyscanTimeout, "-t", "ed25519,ecdsa,rsa"}
	if repo.Port != 0 {
		argv = append(argv, "-p", fmt.Sprint(repo.Port))
	}
	raw, err := s.Probe.RunAsUser(ctx, user, nil, append(argv, "--", repo.Host), nil)
	if err != nil && len(raw) == 0 {
		return nil, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't reach %s to read its host key: %v", repo.Host, err)
	}
	var keys []hostKey
	for _, line := range strings.Split(string(raw), "\n") {
		f := strings.Fields(line)
		if len(f) != 3 || strings.HasPrefix(line, "#") {
			continue
		}
		fp, err := recipes.KeyFingerprint(f[1] + " " + f[2])
		if err != nil {
			continue
		}
		keys = append(keys, hostKey{line: repo.KnownHostsName() + " " + f[1] + " " + f[2], kind: f[1], fingerprint: fp})
	}
	if len(keys) == 0 {
		return nil, rpc.Errorf(protocol.RpcErrorCodeInternal, "%s didn't present an SSH host key. Check the address and that port %d is reachable.", repo.Host, portOr22(repo.Port))
	}
	return keys, nil
}

func portOr22(p int) int {
	if p == 0 {
		return 22
	}
	return p
}

// knownHost reports whether the account's panel known_hosts has the host.
func (s *Service) knownHost(ctx context.Context, user, home string, repo recipes.Repo) (bool, error) {
	_, err := s.Probe.RunAsUser(ctx, user, nil, []string{sshKeygen, "-F", repo.KnownHostsName(), "-f", home + "/.ssh/panel_known_hosts"}, nil)
	var cmdErr *recipes.CommandError
	switch {
	case err == nil:
		return true, nil
	case errors.As(err, &cmdErr):
		return false, nil // exit 1: not found, or no file yet
	}
	return false, internal("Couldn't read known hosts", err)
}

// Key makes the app's deploy key (unless it exists) and trusts the
// repository's host: its built-in key, or the keys the person confirmed.
func (s *Service) Key(ctx context.Context, _ rpc.Caller, p protocol.GitKeyParams) (protocol.GitKeyResult, error) {
	var out protocol.GitKeyResult
	if err := checkSlug(p.App); err != nil {
		return out, err
	}
	repo, err := parseRepo(p.Repo)
	if err != nil {
		return out, err
	}
	if !repo.SSH {
		return out, badRequest("HTTPS repositories use a token, not a deploy key.")
	}
	home, err := s.account(ctx, p.User)
	if err != nil {
		return out, err
	}
	exec := s.NewExecutor("git-key-" + p.App)
	if err := s.trustHost(ctx, exec, p, home, repo); err != nil {
		return out, err
	}
	keyPath := home + "/.ssh/panel_" + p.App
	pub, _, exists, err := s.Probe.ReadFile(ctx, keyPath+".pub")
	if err != nil {
		return out, internal("Couldn't read the key", err)
	}
	if !exists {
		host, _ := s.Probe.Hostname(ctx)
		comment := "panel-" + p.App
		if host != "" && !strings.ContainsAny(host, " '\"") {
			comment += "@" + host
		}
		// The account makes its own key: root never writes into a folder
		// it owns.
		script := "umask 077 && mkdir -p ~/.ssh && exec " + sshKeygen + ` -q -t ed25519 -N "" -C "$1" -f "$2"`
		if err := exec.RunAs(ctx, p.User, []string{bashBin, "-c", script, "keygen", comment, keyPath}, nil, io.Discard); err != nil {
			return out, internal("Couldn't create the deploy key", err)
		}
		if pub, _, _, err = s.Probe.ReadFile(ctx, keyPath+".pub"); err != nil {
			return out, internal("Couldn't read the new key", err)
		}
		out.Created = true
	}
	out.PublicKey = strings.TrimSpace(string(pub))
	out.Fingerprint, _ = recipes.KeyFingerprint(out.PublicKey)
	out.Provider = protocol.GitKeyResultProviderOther
	if prov := repo.Provider(); prov != "" {
		out.Provider = protocol.GitKeyResultProvider(prov)
	}
	if u := repo.DeployKeysURL(); u != "" {
		out.DeployKeysUrl = &u
	}
	return out, nil
}

func (s *Service) trustHost(ctx context.Context, exec recipes.Executor, p protocol.GitKeyParams, home string, repo recipes.Repo) error {
	known, err := s.knownHost(ctx, p.User, home, repo)
	if err != nil || known {
		return err
	}
	var lines []string
	if pinned := repo.PinnedHostKey(); pinned != "" {
		lines = []string{pinned}
	} else {
		if len(p.Trust) == 0 {
			return badRequest("Confirm %s's host key first: the panel doesn't know this host.", repo.Host)
		}
		keys, err := s.scan(ctx, p.User, repo)
		if err != nil {
			return err
		}
		// Only keys the host presents now and the person confirmed.
		for _, k := range keys {
			if slices.Contains(p.Trust, k.fingerprint) {
				lines = append(lines, k.line)
			}
		}
		if len(lines) == 0 {
			return rpc.Errorf(protocol.RpcErrorCodeConflict, "%s no longer presents the key you confirmed. Check it again before trusting it.", repo.Host)
		}
	}
	script := "umask 077 && mkdir -p ~/.ssh && exec " + catBin + ` >> "$1"`
	input := strings.Join(lines, "\n") + "\n"
	if err := exec.RunAs(ctx, p.User, []string{bashBin, "-c", script, "trust", home + "/.ssh/panel_known_hosts"}, []byte(input), io.Discard); err != nil {
		return internal("Couldn't save the host key", err)
	}
	return nil
}

// Access checks the account can read the repository with the app's key or
// the given token, and lists its branches.
func (s *Service) Access(ctx context.Context, _ rpc.Caller, p protocol.GitAccessParams) (protocol.GitAccessResult, error) {
	out := protocol.GitAccessResult{Branches: []string{}}
	if err := checkSlug(p.App); err != nil {
		return out, err
	}
	repo, err := parseRepo(p.Repo)
	if err != nil {
		return out, err
	}
	home, err := s.account(ctx, p.User)
	if err != nil {
		return out, err
	}
	token := deref(p.Token)
	if repo.SSH {
		if _, _, exists, err := s.Probe.ReadFile(ctx, home+"/.ssh/panel_"+p.App+".pub"); err != nil {
			return out, internal("Couldn't read the key", err)
		} else if !exists {
			msg := "There is no deploy key for " + p.App + " yet: create it first."
			out.Message = &msg
			return out, nil
		}
	}
	env, argv, stdin := recipes.GitWithToken(home, p.App, repo, token, "ls-remote", "--symref", p.Repo, "HEAD", "refs/heads/*")
	raw, err := s.Probe.RunAsUser(ctx, p.User, env, argv, stdin)
	if err != nil {
		var cmdErr *recipes.CommandError
		if !errors.As(err, &cmdErr) {
			return out, internal("Couldn't run git", err)
		}
		msg := recipes.GitAccessHint(repo, cmdErr.Output)
		if msg == "" {
			msg = "Git couldn't read the repository: " + strings.TrimSpace(lastLine(cmdErr.Output))
		}
		out.Message = &msg
		return out, nil
	}
	out.Ok = true
	for _, line := range strings.Split(string(raw), "\n") {
		if ref, ok := strings.CutPrefix(line, "ref: refs/heads/"); ok {
			if b, _, found := strings.Cut(ref, "\t"); found {
				out.DefaultBranch = &b
			}
			continue
		}
		if _, ref, ok := strings.Cut(line, "\trefs/heads/"); ok && recipes.ValidBranch(ref) {
			out.Branches = append(out.Branches, ref)
		}
	}
	slices.Sort(out.Branches)
	return out, nil
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

func lastLine(s string) string {
	lines := strings.Split(strings.TrimSpace(s), "\n")
	return lines[len(lines)-1]
}

// Inspect reads the repository's branch to fill the app form.
func (s *Service) Inspect(ctx context.Context, _ rpc.Caller, p protocol.AppsInspectParams) (protocol.AppsInspectResult, error) {
	var out protocol.AppsInspectResult
	if err := checkSlug(p.App); err != nil {
		return out, err
	}
	repo, err := parseRepo(p.Repo)
	if err != nil {
		return out, err
	}
	if !recipes.ValidBranch(p.Branch) {
		return out, badRequest("That isn't a branch name.")
	}
	home, err := s.account(ctx, p.User)
	if err != nil {
		return out, err
	}
	argv := recipes.InspectArgv(p.Repo, p.Branch)
	env, tokenArgv, stdin := recipes.GitWithToken(home, p.App, repo, deref(p.Token))
	if stdin != nil {
		// With a token, GitWithToken's argv is [bash -c <read the token>
		// git]: keep the reading part and run the inspect script after it.
		argv = append(slices.Clone(tokenArgv[:3]), argv...)
	}
	raw, err := s.Probe.RunAsUser(ctx, p.User, env, argv, stdin)
	if err != nil {
		var cmdErr *recipes.CommandError
		if errors.As(err, &cmdErr) {
			msg := recipes.GitAccessHint(repo, cmdErr.Output)
			if msg == "" {
				msg = "Couldn't read the repository: " + lastLine(cmdErr.Output)
			}
			return out, rpc.Errorf(protocol.RpcErrorCodeConflict, "%s", msg)
		}
		return out, internal("Couldn't read the repository", err)
	}
	files, tree := recipes.ParseInspect(string(raw))
	d := recipes.Detect(files, tree)
	out = protocol.AppsInspectResult{
		Runtime: protocol.AppsInspectResultRuntime(d.Runtime), NodeVersion: d.NodeVersion, EnvExample: d.EnvExample,
		Notes: append([]string{}, d.Notes...), Warnings: append([]string{}, d.Warnings...),
		Install: opt(d.Install), Build: opt(d.Build), Migrate: opt(d.Migrate), Start: opt(d.Start),
	}
	if d.Port != 0 {
		out.Port = &d.Port
	}
	return out, nil
}

func opt(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}
