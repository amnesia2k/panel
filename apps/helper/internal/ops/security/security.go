// Package security implements the security.* RPC methods: what the
// dashboard shows about attacks on the server.
package security

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"io/fs"
	"os"
	"sort"
	"strings"
	"time"

	"panel/helper/internal/execx"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// Commands, by absolute path, all read-only.
const (
	journalctlBin = "/usr/bin/journalctl"
	sshdBin       = "/usr/sbin/sshd"
	fail2banBin   = "/usr/bin/fail2ban-client"
)

const (
	// windowHours is how far back failed logins are counted.
	windowHours = 24
	// topSourceCount and maxBannedShown keep the widget small.
	topSourceCount = 5
	maxBannedShown = 50
	probeTimeout   = 15 * time.Second
	// maxJournal bounds the scan; bots can log hundreds of thousands of
	// lines a day, and a cut-off scan only undercounts.
	maxJournal = 32 << 20
)

// Service reads sshd's journal and fail2ban.
type Service struct {
	// Root is prepended to file checks, for tests.
	Root string
	// Run runs a read-only command; tests replace it.
	Run func(ctx context.Context, path string, args ...string) ([]byte, error)
}

// New creates the service.
func New() *Service { return &Service{Run: run} }

// Register adds the security.* methods.
func (s *Service) Register(srv *rpc.Server) {
	rpc.Register(srv, protocol.MethodSecuritySsh, s.SSH)
}

// SSH summarises failed SSH logins and fail2ban's bans.
func (s *Service) SSH(ctx context.Context, _ rpc.Caller, _ rpc.NoParams) (protocol.SecuritySshResult, error) {
	res := protocol.SecuritySshResult{WindowHours: windowHours, TopSources: []protocol.SecuritySshSource{}, Banned: []string{}}
	journal, err := s.Run(ctx, journalctlBin, "--quiet", "--no-pager", "--output=cat",
		"--since=-24h", "--identifier=sshd", "--identifier=sshd-session")
	if err != nil {
		return res, err
	}
	res.FailedLogins, res.TopSources = ParseFailures(journal)
	if cfg, err := s.Run(ctx, sshdBin, "-T"); err == nil {
		res.PasswordLogin = PasswordLogin(cfg)
	}
	res.Fail2Ban = protocol.SecuritySshResultFail2BanMissing
	if _, err := os.Stat(s.Root + fail2banBin); errors.Is(err, fs.ErrNotExist) {
		return res, nil
	}
	status, err := s.Run(ctx, fail2banBin, "status", "sshd")
	if err != nil {
		// Installed, but the server (or its sshd jail) isn't running.
		res.Fail2Ban = protocol.SecuritySshResultFail2BanStopped
		return res, nil //nolint:nilerr // a stopped fail2ban is a state to show, not a failure
	}
	res.Fail2Ban = protocol.SecuritySshResultFail2BanRunning
	banned := ParseBanned(status)
	res.BannedTotal = len(banned)
	res.Banned = banned[:min(len(banned), maxBannedShown)]
	return res, nil
}

// ParseFailures counts failed logins in sshd's log and the addresses with
// the most. A wrong password for an unknown user logs both "Invalid user"
// and "Failed password for invalid user"; only the first counts.
func ParseFailures(journal []byte) (int, []protocol.SecuritySshSource) {
	count := 0
	by := map[string]int{}
	sc := bufio.NewScanner(bytes.NewReader(journal))
	sc.Buffer(make([]byte, 64<<10), 1<<20)
	for sc.Scan() {
		line := sc.Text()
		failed := strings.HasPrefix(line, "Invalid user ") ||
			(strings.HasPrefix(line, "Failed password for ") && !strings.HasPrefix(line, "Failed password for invalid user ")) ||
			(strings.HasPrefix(line, "Failed keyboard-interactive/pam for ") && !strings.Contains(line, " invalid user "))
		if !failed {
			continue
		}
		count++
		if addr := fromAddress(line); addr != "" {
			by[addr]++
		}
	}
	sources := make([]protocol.SecuritySshSource, 0, len(by))
	for a, n := range by {
		sources = append(sources, protocol.SecuritySshSource{Address: a, Count: n})
	}
	sort.Slice(sources, func(i, j int) bool {
		if sources[i].Count != sources[j].Count {
			return sources[i].Count > sources[j].Count
		}
		return sources[i].Address < sources[j].Address
	})
	return count, sources[:min(len(sources), topSourceCount)]
}

// fromAddress is the word after " from ".
func fromAddress(line string) string {
	_, rest, ok := strings.Cut(line, " from ")
	if !ok {
		return ""
	}
	f := strings.Fields(rest)
	if len(f) == 0 {
		return ""
	}
	return f[0]
}

// PasswordLogin reads sshd -T: passwords work if either password or
// keyboard-interactive (PAM's password prompt) authentication is on.
func PasswordLogin(cfg []byte) bool {
	on := false
	for _, line := range strings.Split(string(cfg), "\n") {
		f := strings.Fields(line)
		if len(f) == 2 && (f[0] == "passwordauthentication" || f[0] == "kbdinteractiveauthentication") && f[1] == "yes" {
			on = true
		}
	}
	return on
}

// ParseBanned reads "Banned IP list:" from `fail2ban-client status sshd`.
func ParseBanned(status []byte) []string {
	for _, line := range strings.Split(string(status), "\n") {
		if _, list, ok := strings.Cut(line, "Banned IP list:"); ok {
			return strings.Fields(list)
		}
	}
	return []string{}
}

func run(ctx context.Context, path string, args ...string) ([]byte, error) {
	res, err := execx.Run(ctx, execx.Cmd{Path: path, Args: args, Timeout: probeTimeout, MaxOutput: maxJournal})
	if err != nil {
		return nil, err
	}
	if res.ExitCode != 0 {
		return nil, errors.New(strings.TrimSpace(string(res.Stderr)))
	}
	return res.Stdout, nil
}
