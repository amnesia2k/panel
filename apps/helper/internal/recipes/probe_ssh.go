package recipes

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"regexp"
	"time"

	"panel/helper/internal/execx"
)

// The connection sshd -T -C is asked about. -C needs a host and an
// address as well as the user; these are reserved for documentation
// (RFC 5737, RFC 6761), so no real Match Address or Match Host rule
// matches them by accident. When the config has such rules, the page says
// the answer can depend on where you connect from.
const (
	sshCheckHost = "panel-check.invalid"
	sshCheckAddr = "203.0.113.1"
)

// SSHEffective runs sshd -T (with -C for one account). sshd refuses to
// run without its privilege separation folder, which ssh.service creates
// at start and socket-activated SSH (Ubuntu 24.04) only on the first
// connection after a boot: creating that empty, root-owned runtime folder
// is the one write this read makes.
func (p SystemProber) SSHEffective(ctx context.Context, user string) (SSHSettings, error) {
	if _, err := os.Stat(p.Root + sshdBin); errors.Is(err, fs.ErrNotExist) {
		return nil, ErrNoSSHD
	}
	// #nosec G301 -- sshd's own runtime folder, 0755 as ssh.service makes it.
	if err := os.MkdirAll(p.Root+sshdRunDir, 0o755); err != nil {
		return nil, err
	}
	args := []string{"-T"}
	if user != "" {
		args = append(args, "-C", "user="+user+",host="+sshCheckHost+",addr="+sshCheckAddr)
	}
	out, err := p.run(ctx, sshdBin, args...)
	if err != nil {
		return nil, err
	}
	return ParseSSHDSettings(out), nil
}

// ErrNoSSHD means the OpenSSH server isn't installed.
var ErrNoSSHD = errors.New("the OpenSSH server isn't installed")

// KeyLoginsOf reads the journal for an account's key logins, newest last.
// --grep keeps the read to that account's lines; short-iso puts the time
// at the start of each line.
func (p SystemProber) KeyLoginsOf(ctx context.Context, user string, since time.Time) ([]KeyLogin, error) {
	if !usernamePattern.MatchString(user) {
		return nil, fmt.Errorf("%q isn't an account name", user)
	}
	args := []string{"--quiet", "--no-pager", "--output=short-iso", "--identifier=sshd", "--identifier=sshd-session",
		"--case-sensitive=true", "--grep=" + keyLoginMarker + regexp.QuoteMeta(user) + " "}
	if !since.IsZero() {
		args = append(args, "--since=@"+fmt.Sprint(since.Unix()))
	}
	res, err := execx.Run(ctx, execx.Cmd{Path: journalctlBin, Args: args, Timeout: sshScanTimeout, MaxOutput: maxProbeOutput})
	if err != nil {
		return nil, fmt.Errorf("journalctl: %w", err)
	}
	if grepFoundNothing(res) {
		return nil, nil
	}
	if res.ExitCode != 0 {
		return nil, fmt.Errorf("journalctl exited %d: %s", res.ExitCode, lastLine(res.Stderr))
	}
	var out []KeyLogin
	for _, l := range ParseKeyLoginLines(res.Stdout) {
		if l.User == user {
			out = append(out, l)
		}
	}
	return out, nil
}

// PanelAddedKeys asks the change journal (main wires AddedKeys to it).
func (p SystemProber) PanelAddedKeys(_ context.Context, user string) ([]string, error) {
	if p.AddedKeys == nil {
		return nil, nil
	}
	return p.AddedKeys(user)
}
