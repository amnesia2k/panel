package tools

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// UserRunner runs argv as a person's account (never root or a system
// account) with HOME set, feeding it stdin, and returns its output.
type UserRunner func(ctx context.Context, user string, argv []string, stdin []byte) ([]byte, error)

const (
	bashBin = "/bin/bash"
	// MaxConfigBytes bounds a config file the editor opens or saves: far
	// more than any dotfile, small enough for a textarea.
	MaxConfigBytes = 256 << 10
	// maxFolderFiles bounds the files offered from a config folder.
	maxFolderFiles = 200
	// maxConfigBackups are kept per account and file, newest first.
	maxConfigBackups = 10
)

// accountPattern is the shape of a Linux account name; RunAsUser still
// checks the account exists and is a person's.
var accountPattern = regexp.MustCompile(`^[a-z_][a-z0-9_-]{0,31}$`)

// segmentPattern is one folder or file name in a config path: no "..", no
// leading dash, nothing a shell or a terminal would read specially.
var segmentPattern = regexp.MustCompile(`^[A-Za-z0-9_.][A-Za-z0-9_.+-]{0,99}$`)

// configReadScript runs as the account: $1 is the file to read, the rest
// are files to report on, and $CONFIG_FOLDER a folder to list. It prints
// HOME, then "1 path"/"0 path" for each file, then "F path" for each file
// in the folder, then "--", then the file's state and content. Following a
// link is fine: it runs as the account, so it reads only what the account
// can.
const configReadScript = `set -u
cd "$HOME" || exit 3
printf '%s\n' "$HOME"
file=$1; shift
for p in "$@"; do if [ -f "$p" ]; then printf '1 %s\n' "$p"; else printf '0 %s\n' "$p"; fi; done
if [ -n "$CONFIG_FOLDER" ] && [ -d "$CONFIG_FOLDER" ]; then
  find "$CONFIG_FOLDER" -maxdepth 4 -type f \( -name '*.lua' -o -name '*.vim' \) -not -path '*/.git/*' -printf 'F %p\n' 2>/dev/null | head -n 200
fi
echo --
if [ -f "$file" ]; then echo E; head -c 262145 -- "$file"; elif [ -e "$file" ]; then echo N; else echo M; fi
`

// configWriteScript runs as the account and replaces $1 (relative to HOME)
// with stdin atomically: written beside it, then renamed over it. A link
// (a dotfiles repository) is written through, so it stays a link; the
// file keeps its mode.
const configWriteScript = `set -eu
umask 022
cd "$HOME"
f=$1
if [ -L "$f" ]; then f=$(readlink -f -- "$f"); fi
d=$(dirname -- "$f")
mkdir -p -- "$d"
t=$(mktemp "$d/.panel-edit.XXXXXX")
trap 'rm -f -- "$t"' EXIT
cat > "$t"
if [ -e "$f" ]; then chmod --reference="$f" -- "$t"; else chmod 644 -- "$t"; fi
mv -f -- "$t" "$f"
trap - EXIT
`

// ConfigService answers tools.configGet and tools.configSet.
type ConfigService struct {
	RunAs UserRunner
	// StateDir holds the backups: <StateDir>/tool-config-backups.
	StateDir string
	Now      func() time.Time
}

// Register adds tools.configGet and tools.configSet.
func (c *ConfigService) Register(srv *rpc.Server) {
	rpc.Register(srv, protocol.MethodToolsConfigGet, c.Get)
	rpc.Register(srv, protocol.MethodToolsConfigSet, c.Set)
}

func badRequest(format string, args ...any) error {
	return rpc.Errorf(protocol.RpcErrorCodeBadRequest, format, args...)
}

// configTool finds a tool that has config files.
func configTool(id string) (Tool, error) {
	for _, t := range Catalog {
		if t.ID == id && len(t.ConfigFiles) > 0 {
			return t, nil
		}
	}
	return Tool{}, rpc.Errorf(protocol.RpcErrorCodeNotFound, "Panel has no config file to open for %q.", id)
}

// configPath checks that p is one of the tool's files, or a file with one
// of its extensions inside its config folder.
func configPath(t Tool, p string) (string, error) {
	if p == "" {
		return t.ConfigFiles[0], nil
	}
	if slices.Contains(t.ConfigFiles, p) {
		return p, nil
	}
	if t.ConfigFolder == "" || path.Clean(p) != p || !strings.HasPrefix(p, t.ConfigFolder+"/") || !slices.Contains(t.ConfigExts, path.Ext(p)) {
		return "", badRequest("%s isn't one of %s's config files.", p, t.Name)
	}
	for _, seg := range strings.Split(p, "/") {
		if seg == ".." || !segmentPattern.MatchString(seg) {
			return "", badRequest("%s isn't a name the panel will write.", p)
		}
	}
	return p, nil
}

func checkAccount(user string) error {
	if !accountPattern.MatchString(user) || user == "root" {
		return badRequest("Pick a person's account, not root.")
	}
	return nil
}

// Get opens one of a tool's config files for an account.
func (c *ConfigService) Get(ctx context.Context, _ rpc.Caller, p protocol.ToolsConfigGetParams) (protocol.ToolsConfigGetResult, error) {
	t, err := configTool(p.Tool)
	if err != nil {
		return protocol.ToolsConfigGetResult{}, err
	}
	if err := checkAccount(p.User); err != nil {
		return protocol.ToolsConfigGetResult{}, err
	}
	want := ""
	if p.Path != nil {
		want = *p.Path
	}
	file, err := configPath(t, want)
	if err != nil {
		return protocol.ToolsConfigGetResult{}, err
	}
	return c.read(ctx, t, p.User, file)
}

func (c *ConfigService) read(ctx context.Context, t Tool, user, file string) (protocol.ToolsConfigGetResult, error) {
	argv := append([]string{bashBin, "-c", "CONFIG_FOLDER=" + shellWord(t.ConfigFolder) + "\n" + configReadScript, "config", file}, t.ConfigFiles...)
	raw, err := c.RunAs(ctx, user, argv, nil)
	if err != nil {
		return protocol.ToolsConfigGetResult{}, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "Couldn't open %s's files: %v", user, err)
	}
	return parseConfigRead(t, user, file, raw)
}

// shellWord quotes a fixed catalog value for the script's first line.
func shellWord(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

// parseConfigRead turns configReadScript's output into the answer.
func parseConfigRead(t Tool, user, file string, raw []byte) (protocol.ToolsConfigGetResult, error) {
	head, body, ok := strings.Cut(string(raw), "\n--\n")
	if !ok {
		return protocol.ToolsConfigGetResult{}, rpc.Errorf(protocol.RpcErrorCodeInternal, "unexpected answer reading %s's config", user)
	}
	lines := strings.Split(head, "\n")
	out := protocol.ToolsConfigGetResult{User: user, Home: lines[0], Path: file, Folder: t.ConfigFolder, Files: []protocol.ToolConfigFile{},
		Extensions: append([]string{}, t.ConfigExts...)}
	seen := map[string]bool{}
	for _, line := range lines[1:] {
		kind, p, _ := strings.Cut(line, " ")
		if p == "" || seen[p] {
			continue
		}
		switch kind {
		case "1", "0":
			seen[p] = true
			out.Files = append(out.Files, protocol.ToolConfigFile{Path: p, Exists: kind == "1"})
		case "F":
			if _, err := configPath(t, p); err == nil && len(out.Files) < maxFolderFiles {
				seen[p] = true
				out.Files = append(out.Files, protocol.ToolConfigFile{Path: p, Exists: true})
			}
		}
	}
	// The tool's own files first, then the folder's in name order.
	fixed := len(t.ConfigFiles)
	if fixed < len(out.Files) {
		rest := out.Files[fixed:]
		sort.Slice(rest, func(i, j int) bool { return rest[i].Path < rest[j].Path })
	}
	state, content, _ := strings.Cut(body, "\n")
	switch state {
	case "E":
		if len(content) > MaxConfigBytes {
			return out, badRequest("%s is over %d KB, too big for the editor. Edit it over SSH.", file, MaxConfigBytes>>10)
		}
		if !isText(content) {
			return out, badRequest("%s isn't a text file.", file)
		}
		out.Exists, out.Content = true, content
	case "N":
		return out, badRequest("%s isn't a regular file.", file)
	}
	out.Sha256 = digest(out.Content, out.Exists)
	return out, nil
}

func isText(s string) bool { return utf8.ValidString(s) && !strings.ContainsRune(s, 0) }

// digest identifies a version of a file; a missing file has its own, so
// saving a new file fails if someone created it meanwhile.
func digest(content string, exists bool) string {
	if !exists {
		return "missing"
	}
	sum := sha256.Sum256([]byte(content))
	return hex.EncodeToString(sum[:])
}

// Set saves a config file, refusing when it changed since it was opened,
// and keeps the previous version as a root-only backup.
func (c *ConfigService) Set(ctx context.Context, _ rpc.Caller, p protocol.ToolsConfigSetParams) (protocol.ToolsConfigSetResult, error) {
	t, err := configTool(p.Tool)
	if err != nil {
		return protocol.ToolsConfigSetResult{}, err
	}
	if err := checkAccount(p.User); err != nil {
		return protocol.ToolsConfigSetResult{}, err
	}
	file, err := configPath(t, p.Path)
	if err != nil {
		return protocol.ToolsConfigSetResult{}, err
	}
	if !isText(p.Content) {
		return protocol.ToolsConfigSetResult{}, badRequest("A config file must be text.")
	}
	if len(p.Content) > MaxConfigBytes {
		return protocol.ToolsConfigSetResult{}, badRequest("The file is over %d KB; the panel won't save it.", MaxConfigBytes>>10)
	}
	current, err := c.read(ctx, t, p.User, file)
	if err != nil {
		return protocol.ToolsConfigSetResult{}, err
	}
	if current.Sha256 != p.BaseSha256 {
		return protocol.ToolsConfigSetResult{}, rpc.Errorf(protocol.RpcErrorCodeConflict, "%s changed since you opened it (over SSH, or in another tab). Open it again to see the new version.", file)
	}
	content := p.Content
	if content != "" && !strings.HasSuffix(content, "\n") {
		content += "\n"
	}
	out := protocol.ToolsConfigSetResult{Saved: true, Sha256: digest(content, true)}
	if current.Exists {
		if current.Content == content {
			return out, nil
		}
		backup, err := c.backup(p.User, file, current.Content)
		if err != nil {
			return protocol.ToolsConfigSetResult{}, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't back up %s: %v", file, err)
		}
		out.Backup = &backup
	}
	if _, err := c.RunAs(ctx, p.User, []string{bashBin, "-c", configWriteScript, "config", file}, []byte(content)); err != nil {
		return protocol.ToolsConfigSetResult{}, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't save %s: %v", file, err)
	}
	return out, nil
}

// backup keeps content under <StateDir>/tool-config-backups/<user>/<file>,
// root-only, and prunes all but the newest maxConfigBackups.
func (c *ConfigService) backup(user, file, content string) (string, error) {
	if c.StateDir == "" {
		return "", errors.New("no state directory")
	}
	dir := filepath.Join(c.StateDir, "tool-config-backups", user, strings.ReplaceAll(file, "/", "__"))
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	now := time.Now
	if c.Now != nil {
		now = c.Now
	}
	name := filepath.Join(dir, now().UTC().Format("20060102-150405.000"))
	if err := os.WriteFile(name, []byte(content), 0o600); err != nil {
		return "", err
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return name, nil
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		names = append(names, e.Name())
	}
	sort.Strings(names)
	for len(names) > maxConfigBackups {
		if err := os.Remove(filepath.Join(dir, names[0])); err != nil {
			return name, fmt.Errorf("pruning backups: %w", err)
		}
		names = names[1:]
	}
	return name, nil
}
