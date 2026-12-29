package recipes

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"panel/helper/internal/execx"
)

// systemdRun is how changing commands run: each in its own transient
// service, not as a child of the helper. Three reasons:
//   - the helper's unit is sandboxed (ProtectSystem, UMask=0077); package
//     scripts need a normal system and umask 022, or they leave files only
//     root can read;
//   - if the helper restarts mid-install, dpkg keeps going instead of being
//     killed halfway, which is what breaks a package database;
//   - the run shows up in systemctl and journalctl under its own name.
const systemdRun = "/usr/bin/systemd-run"

// commandTimeout bounds one command. A slow mirror can make a big install
// take many minutes; past this, something is stuck.
const commandTimeout = 30 * time.Minute

// SystemExecutor changes the real machine. Root is prepended to file paths
// for tests; BackupDir holds copies of replaced files.
type SystemExecutor struct {
	Root      string
	BackupDir string
	// JobID names the transient units and the backup folder.
	JobID string
}

// The real machine implements both sides.
var (
	_ Executor = SystemExecutor{}
	_ Prober   = SystemProber{}
)

// Run runs argv in a transient unit and waits for it.
func (e SystemExecutor) Run(ctx context.Context, argv []string, out io.Writer) error {
	return e.run(ctx, argv, nil, out)
}

// JobDir creates (0700) and returns BackupDir/<job>.
func (e SystemExecutor) JobDir() (string, error) {
	dir := filepath.Join(e.BackupDir, e.JobID)
	return dir, os.MkdirAll(e.Root+dir, 0o700)
}

// downloadTimeout bounds one download; a 70 MB Go release takes seconds on
// a VPS, minutes on a slow link.
const downloadTimeout = 20 * time.Minute

// downloadProgressStep is how often (in bytes) the job output says how far
// a download got.
const downloadProgressStep = 10 << 20

// Download fetches url over HTTPS into JobDir, hashing as it goes. A wrong
// size or sha256 deletes the file: nothing unverified is ever used.
func (e SystemExecutor) Download(ctx context.Context, url, want string, size int64, out io.Writer) (string, error) {
	if !strings.HasPrefix(url, "https://") {
		return "", errors.New("downloads must use https")
	}
	dir, err := e.JobDir()
	if err != nil {
		return "", err
	}
	dest := filepath.Join(dir, filepath.Base(url))
	ctx, cancel := context.WithTimeout(ctx, downloadTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return "", err
	}
	_, _ = fmt.Fprintf(out, "Downloading %s\n", url)
	res, err := http.DefaultClient.Do(req) // #nosec G107 -- url is built from a release table in the helper.
	if err != nil {
		return "", fmt.Errorf("download %s: %w", url, err)
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode != http.StatusOK {
		return "", fmt.Errorf("download %s: %s", url, res.Status)
	}
	// #nosec G304 -- dest is the job's own folder plus the base name of a URL from a release table.
	f, err := os.OpenFile(e.Root+dest, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return "", err
	}
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, h, &progress{out: out, total: size}), io.LimitReader(res.Body, size+1))
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil && n != size {
		err = fmt.Errorf("expected %d bytes, got %d", size, n)
	}
	if got := hex.EncodeToString(h.Sum(nil)); err == nil && got != want {
		err = fmt.Errorf("sha256 is %s, expected %s", got, want)
	}
	if err != nil {
		_ = os.Remove(e.Root + dest)
		return "", fmt.Errorf("download %s: %w", url, err)
	}
	_, _ = fmt.Fprintln(out, "Download complete; sha256 matches")
	return dest, nil
}

// progress prints a line every downloadProgressStep bytes.
type progress struct {
	out        io.Writer
	total, got int64
}

func (p *progress) Write(b []byte) (int, error) {
	before := p.got / downloadProgressStep
	p.got += int64(len(b))
	if p.got/downloadProgressStep > before {
		_, _ = fmt.Fprintf(p.out, "Downloaded %d of %d MB\n", p.got>>20, p.total>>20)
	}
	return len(b), nil
}

// RunInput runs argv with stdin. systemd-run --pipe hands it through.
func (e SystemExecutor) RunInput(ctx context.Context, argv []string, stdin []byte, out io.Writer) error {
	return e.run(ctx, argv, stdin, out)
}

// RunAs runs argv as user in a transient unit: User= gives it the user's
// HOME, groups and environment, and NoNewPrivileges keeps sudo out of it.
func (e SystemExecutor) RunAs(ctx context.Context, account string, argv []string, stdin []byte, out io.Writer) error {
	if account == "" || account == "root" {
		return errors.New("RunAs is for accounts other than root")
	}
	return e.run(ctx, argv, stdin, out, "--uid="+account, "--property=WorkingDirectory=~", "--property=NoNewPrivileges=yes")
}

func (e SystemExecutor) run(ctx context.Context, argv []string, stdin []byte, out io.Writer, extra ...string) error {
	if len(argv) == 0 || !filepath.IsAbs(argv[0]) {
		return execx.ErrNotAbsolute
	}
	args := append(extra,
		"--wait", "--pipe", "--quiet", "--collect",
		"--service-type=exec",
		"--description=Panel job "+e.JobID,
		"--property=UMask=0022",
		// apt and debconf must never wait for an answer nobody can give;
		// needrestart lists services instead of asking which to restart.
		"--setenv=DEBIAN_FRONTEND=noninteractive",
		"--setenv=NEEDRESTART_MODE=l",
		"--",
	)
	res, err := execx.Run(ctx, execx.Cmd{
		Path: systemdRun, Args: append(args, argv...), Timeout: commandTimeout, Output: out, Stdin: stdin,
	})
	if err != nil {
		return err
	}
	if res.ExitCode != 0 {
		if why := lastLine(res.Stderr); why != "" {
			return fmt.Errorf("%s exited with code %d: %s", filepath.Base(argv[0]), res.ExitCode, why)
		}
		return fmt.Errorf("%s exited with code %d", filepath.Base(argv[0]), res.ExitCode)
	}
	return nil
}

// maxReasonLength keeps an error message to one readable line.
const maxReasonLength = 300

// lastLine is the last non-empty line a failed command printed on stderr,
// usually the reason ("E: Unable to locate package x").
func lastLine(stderr []byte) string {
	lines := strings.Split(strings.TrimSpace(string(stderr)), "\n")
	last := strings.TrimSpace(lines[len(lines)-1])
	if len(last) > maxReasonLength {
		last = last[:maxReasonLength] + "…"
	}
	return last
}

// WriteFile writes to a temporary file in the same directory, syncs it and
// renames it over the target, so the file is never half-written. The
// directory must already exist: drop-in directories belong to the package
// that reads them, and a missing one means that package isn't installed.
func (e SystemExecutor) WriteFile(path string, content []byte, mode fs.FileMode) error {
	full := e.Root + path
	dir := filepath.Dir(full)
	if _, err := os.Stat(dir); err != nil {
		return fmt.Errorf("%s doesn't exist: is the program that reads it installed?", filepath.Dir(path))
	}
	// A leading dot and no known extension: apt, sysctl, sshd and systemd
	// all ignore it for the moment it exists.
	tmp, err := os.CreateTemp(dir, "."+filepath.Base(full)+".panel-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	ok := false
	defer func() {
		if !ok {
			_ = os.Remove(tmpName)
		}
	}()
	if _, err := tmp.Write(content); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Chmod(mode); err != nil {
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
	if err := os.Rename(tmpName, full); err != nil {
		return err
	}
	ok = true
	return nil
}

// RemoveFile deletes a file the panel wrote.
func (e SystemExecutor) RemoveFile(path string) error {
	err := os.Remove(e.Root + path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	return err
}

// Backup copies a file into BackupDir/<job>/, named after its full path
// ("/etc/ssh/sshd_config.d/x.conf" becomes "etc_ssh_sshd_config.d_x.conf").
// Backups live outside the drop-in directories so no program loads them.
func (e SystemExecutor) Backup(path string, content []byte, mode fs.FileMode) (string, error) {
	dir := filepath.Join(e.BackupDir, e.JobID)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	name := strings.ReplaceAll(strings.TrimPrefix(path, "/"), "/", "_")
	dest := filepath.Join(dir, name)
	// A job can change one file twice (a site's vhost: HTTP, then HTTPS).
	// Keep every copy: the first one is the file as it was before the job.
	for n := 2; ; n++ {
		if _, err := os.Lstat(dest); errors.Is(err, fs.ErrNotExist) {
			break
		}
		dest = filepath.Join(dir, fmt.Sprintf("%s.%d", name, n))
	}
	if err := os.WriteFile(dest, content, mode&0o600); err != nil {
		return "", err
	}
	return dest, nil
}

// MakeDir creates path (mode, owned by owner) unless it is already a real
// directory. A symlink there is refused: a user could otherwise point
// their ~/.ssh at /etc and have the panel write into it as root.
func (e SystemExecutor) MakeDir(path string, mode fs.FileMode, owner string) error {
	full := e.Root + path
	info, err := os.Lstat(full)
	switch {
	case err == nil && info.IsDir():
		return nil
	case err == nil:
		return fmt.Errorf("%s exists and isn't a folder", path)
	case !errors.Is(err, fs.ErrNotExist):
		return err
	}
	if err := os.Mkdir(full, mode); err != nil {
		return err
	}
	// Mkdir applies the helper's umask (0077); set the mode asked for.
	if err := os.Chmod(full, mode); err != nil {
		return err
	}
	if owner == "" {
		return nil
	}
	return e.Chown(path, owner)
}

// Chown gives path to owner and their login group, never following a link.
func (e SystemExecutor) Chown(path, owner string) error {
	u, err := user.Lookup(owner)
	if err != nil {
		return err
	}
	uid, err := strconv.Atoi(u.Uid)
	if err != nil {
		return err
	}
	gid, err := strconv.Atoi(u.Gid)
	if err != nil {
		return err
	}
	return os.Lchown(e.Root+path, uid, gid)
}

// Symlink makes the link.
func (e SystemExecutor) Symlink(target, path string) error {
	return os.Symlink(target, e.Root+path)
}

// Chmod refuses symlinks: a user who owns the parent could otherwise swap
// the folder for a link to a system file.
func (e SystemExecutor) Chmod(path string, mode fs.FileMode) error {
	info, err := os.Lstat(e.Root + path)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return fmt.Errorf("%s isn't a folder", path)
	}
	return os.Chmod(e.Root+path, mode)
}

// httpCheckTimeout bounds http.check: a site that takes longer to answer
// isn't working.
const httpCheckTimeout = 20 * time.Second

// HTTPStatus fetches url once, with certificate checks, without
// following redirects (an http-to-https redirect is an answer too).
func (e SystemExecutor) HTTPStatus(ctx context.Context, url, connectTo string, insecure bool) (int, error) {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	if connectTo != "" {
		dialer := &net.Dialer{Timeout: httpCheckTimeout}
		transport.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
			_, port, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, err
			}
			return dialer.DialContext(ctx, network, net.JoinHostPort(connectTo, port))
		}
	}
	if insecure {
		// #nosec G402 -- only for a staging certificate, which is untrusted by design.
		transport.TLSClientConfig = &tls.Config{InsecureSkipVerify: true}
	}
	client := &http.Client{
		Timeout:       httpCheckTimeout,
		Transport:     transport,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return 0, err
	}
	res, err := client.Do(req) // #nosec G107 -- the URL comes from a recipe and validated inputs.
	if err != nil {
		return 0, err
	}
	_ = res.Body.Close()
	return res.StatusCode, nil
}

// enginePostPrefix: PostJSON only talks to engines on this server.
const enginePostPrefix = "http://127.0.0.1:"

var _ enginePoster = SystemExecutor{}

// PostJSON sends one JSON request to an engine listening on 127.0.0.1,
// with a basic-auth login when user isn't empty, and returns the status
// and up to enginePostLimit bytes of the answer. No redirects: the login
// must not follow the request anywhere else.
func (e SystemExecutor) PostJSON(ctx context.Context, url, user, password string, body []byte) (int, []byte, error) {
	if !strings.HasPrefix(url, enginePostPrefix) {
		return 0, nil, errors.New("engine requests go to 127.0.0.1 only")
	}
	client := &http.Client{
		Timeout:       httpCheckTimeout,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	if user != "" {
		req.SetBasicAuth(user, password)
	}
	res, err := client.Do(req) // #nosec G107 -- a fixed 127.0.0.1 URL from the helper.
	if err != nil {
		return 0, nil, err
	}
	defer func() { _ = res.Body.Close() }()
	answer, err := io.ReadAll(io.LimitReader(res.Body, enginePostLimit))
	return res.StatusCode, answer, err
}
