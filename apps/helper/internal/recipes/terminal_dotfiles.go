package recipes

import (
	"encoding/base64"
	"fmt"
	"slices"
	"strings"
)

// Dotfiles from a Git repository. Planning clones it read-only as the
// account into a throwaway folder (no checkout, so no hooks, filters or
// the repository's config ever run) and reads the files at its top level.
// Each becomes a user.file change: the preview shows every file it adds or
// replaces with a diff, a replaced file is backed up root-only, and undo
// puts it back. Applying writes exactly what was previewed; if the
// repository moved on in between, the plan no longer matches and nothing
// is written.
//
// Only regular files at the top (.bashrc, .gitconfig, .vimrc ...). Folders
// such as .config are skipped with a note: one file at a time is what can
// be previewed and undone safely.

const (
	maxDotfiles     = 40
	maxDotfileBytes = 64 << 10
)

// dotfilesSkipped are top-level names that describe the repository, not a
// home folder.
var dotfilesSkipped = []string{".git", ".gitignore", ".gitmodules", ".gitattributes", ".github", ".DS_Store", ".editorconfig", ".travis.yml", ".pre-commit-config.yaml"}

// dotfilesScript prints the commit, then one line per top-level entry:
// "<mode> <type> <size>\t<name>\t<base64 content or ->". $1 is the URL.
const dotfilesScript = `set -eu
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git clone --quiet --depth 1 --no-checkout -- "$1" "$tmp/r" >&2
cd "$tmp/r"
git rev-parse HEAD
git ls-tree --full-tree -l HEAD | while IFS="$(printf '\t')" read -r meta name; do
  set -- $meta
  if [ "$2" = blob ] && [ "$4" -le ` + "65536" + ` ]; then
    printf '%s %s %s\t%s\t%s\n' "$1" "$2" "$4" "$name" "$(git cat-file blob "$3" | base64 -w0)"
  else
    printf '%s %s %s\t%s\t-\n' "$1" "$2" "${4:-0}" "$name"
  fi
done
`

// dotfile is one file the repository offers.
type dotfile struct {
	Name, Mode string
	Content    []byte
}

// ParseDotfilesListing reads dotfilesScript's output into the commit, the
// files to import and the names skipped (with why).
func ParseDotfilesListing(out string) (string, []dotfile, []string, error) {
	lines := strings.Split(strings.TrimRight(out, "\n"), "\n")
	commit := strings.TrimSpace(lines[0])
	if len(commit) != 40 && len(commit) != 64 {
		return "", nil, nil, fmt.Errorf("unexpected answer from git: %q", lines[0])
	}
	var files []dotfile
	var skipped []string
	for _, line := range lines[1:] {
		f := strings.SplitN(line, "\t", 3)
		if len(f) != 3 {
			continue
		}
		meta, name, data := strings.Fields(f[0]), f[1], f[2]
		if len(meta) < 2 || !strings.HasPrefix(name, ".") || slices.Contains(dotfilesSkipped, name) {
			continue
		}
		switch {
		case meta[1] == "tree":
			skipped = append(skipped, name+"/ (a folder)")
			continue
		case meta[0] == "120000":
			skipped = append(skipped, name+" (a symlink)")
			continue
		case meta[1] != "blob" || data == "-":
			skipped = append(skipped, name+" (over 64 KB)")
			continue
		case !userFilePattern.MatchString(name):
			skipped = append(skipped, name+" (an unusual name)")
			continue
		}
		content, err := base64.StdEncoding.DecodeString(data)
		if err != nil || len(content) > maxDotfileBytes {
			skipped = append(skipped, name+" (unreadable)")
			continue
		}
		if slices.Contains(content, 0) {
			skipped = append(skipped, name+" (not text)")
			continue
		}
		mode := "0644"
		if meta[0] == "100755" {
			mode = "0755"
		}
		files = append(files, dotfile{Name: name, Mode: mode, Content: content})
	}
	if len(files) > maxDotfiles {
		return "", nil, nil, fmt.Errorf("the repository has %d dotfiles at its top; the panel imports up to %d", len(files), maxDotfiles)
	}
	return commit, files, skipped, nil
}

func (pl *planner) dotfiles(s Step) error {
	name, home, err := pl.personHome(s)
	if err != nil {
		return err
	}
	installed, err := pl.packages()
	if err != nil {
		return err
	}
	if !installed["git"] {
		return &BlockedError{Reason: "Git isn't installed. Install it first (Tools › Git)."}
	}
	url := pl.settingString(s, "repo")
	// BatchMode: an SSH URL with no key or an unknown host fails at once
	// instead of waiting for a prompt nobody can answer.
	env := []string{"GIT_TERMINAL_PROMPT=0", "GIT_SSH_COMMAND=ssh -o BatchMode=yes"}
	out, err := pl.probe.RunAsUser(pl.ctx, name, env, []string{bashBin, "-c", dotfilesScript, "dotfiles", url}, nil)
	if err != nil {
		return &BlockedError{Reason: "The repository couldn't be read as " + name + ": " + err.Error() + ". A private repository needs " + name + "'s SSH key added to it (a deploy key is enough)."}
	}
	commit, files, skipped, err := ParseDotfilesListing(string(out))
	if err != nil {
		return &BlockedError{Reason: err.Error()}
	}
	if len(files) == 0 {
		return &BlockedError{Reason: "The repository has no dotfiles at its top level (files like .bashrc or .vimrc) to import."}
	}
	short := commit[:7]
	for _, f := range files {
		before := len(pl.plan.Changes)
		step := Step{Kind: StepUserFile, Path: home + "/" + f.Name, Mode: f.Mode}
		if err := planWrite(pl.ctx, pl.plan, step, string(f.Content), pl.probe); err != nil {
			return err
		}
		if len(pl.plan.Changes) == before {
			continue
		}
		c := &pl.plan.Changes[len(pl.plan.Changes)-1]
		c.Owner = name
		c.Summary = "Add ~/" + f.Name + " from the repository (commit " + short + ")"
		if c.Previous != nil {
			c.Summary = "Replace ~/" + f.Name + " with the repository's (commit " + short + "); the current one is backed up and undo puts it back"
		}
	}
	if len(skipped) > 0 {
		pl.warn("Not imported: " + strings.Join(skipped, ", ") + ". Copy those by hand if you need them.")
	}
	return nil
}
