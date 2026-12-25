package recipes

import (
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Aliases, environment variables, PATH entries and a prompt, kept in a
// managed block of ~/.bashrc (and ~/.zshrc when there is one).
//
// The three list types below are the only multi-line inputs. Alias commands
// and variable values are free text like InputCommand: they land only in
// the account's own shell file, single-quoted, and run only as that
// account, which could type them into its own shell anyway. The names are
// strict, and nothing in a value can end the quoting or start a new line.

const (
	// InputAliases is one alias per line: name=command.
	InputAliases InputType = "aliases"
	// InputEnvVars is one variable per line: NAME=value.
	InputEnvVars InputType = "envvars"
	// InputPaths is one folder per line, absolute or under ~/.
	InputPaths InputType = "paths"
)

const (
	maxListLines    = 50
	maxListLineSize = 300
)

var (
	aliasNamePattern = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_.-]{0,39}$`)
	envNamePattern   = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,63}$`)
	pathEntryPattern = regexp.MustCompile(`^(~|/)[A-Za-z0-9._/+@-]{0,200}$`)
	// reservedEnv are variables the profile mustn't set: PATH has its own
	// field, the prompt its own choice, and the rest belong to login.
	reservedEnv = []string{"PATH", "HOME", "USER", "LOGNAME", "SHELL", "PS1", "PROMPT", "PWD", "EDITOR", "VISUAL"}
)

func init() {
	optionalWhenEmpty = append(optionalWhenEmpty, InputAliases, InputEnvVars, InputPaths)
}

// coerceTerminal validates the list inputs; ok is false for other types.
func (in *Input) coerceTerminal(raw any) (any, bool, error) {
	var parse func(string) ([][2]string, error)
	switch in.Type {
	case InputAliases:
		parse = ParseAliases
	case InputEnvVars:
		parse = ParseEnvVars
	case InputPaths:
		parse = func(s string) ([][2]string, error) {
			paths, err := ParsePaths(s)
			out := make([][2]string, len(paths))
			for i, p := range paths {
				out[i] = [2]string{p, ""}
			}
			return out, err
		}
	default:
		return nil, false, nil
	}
	if raw == nil {
		return "", true, nil
	}
	s, err := asString(raw)
	if err != nil {
		return nil, true, err
	}
	if _, err := parse(s); err != nil {
		return nil, true, err
	}
	return s, true, nil
}

// listLines splits a list input into its non-blank lines, trimmed.
func listLines(s string) ([]string, error) {
	var out []string
	for i, line := range strings.Split(strings.ReplaceAll(s, "\r\n", "\n"), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if len(line) > maxListLineSize || !utf8.ValidString(line) || strings.IndexFunc(line, unicode.IsControl) >= 0 {
			return nil, fmt.Errorf("line %d: one line of up to %d characters", i+1, maxListLineSize)
		}
		out = append(out, line)
	}
	if len(out) > maxListLines {
		return nil, fmt.Errorf("up to %d lines", maxListLines)
	}
	return out, nil
}

func parsePairs(s string, name *regexp.Regexp, what string) ([][2]string, error) {
	lines, err := listLines(s)
	if err != nil {
		return nil, err
	}
	var out [][2]string
	seen := map[string]bool{}
	for _, line := range lines {
		k, v, ok := strings.Cut(line, "=")
		k, v = strings.TrimSpace(k), strings.TrimSpace(v)
		if !ok || v == "" {
			return nil, fmt.Errorf("%q: write it as %s", line, what)
		}
		if !name.MatchString(k) {
			return nil, fmt.Errorf("%q isn't a name the shell accepts", k)
		}
		if seen[k] {
			return nil, fmt.Errorf("%s is set twice", k)
		}
		seen[k] = true
		out = append(out, [2]string{k, v})
	}
	return out, nil
}

// ParseAliases reads "name=command" lines.
func ParseAliases(s string) ([][2]string, error) {
	return parsePairs(s, aliasNamePattern, "name=command, like ll=ls -alF")
}

// ParseEnvVars reads "NAME=value" lines.
func ParseEnvVars(s string) ([][2]string, error) {
	pairs, err := parsePairs(s, envNamePattern, "NAME=value, like NODE_ENV=production")
	if err != nil {
		return nil, err
	}
	for _, p := range pairs {
		if slices.Contains(reservedEnv, strings.ToUpper(p[0])) {
			return nil, fmt.Errorf("%s can't be set here: %s", p[0], reservedReason(p[0]))
		}
	}
	return pairs, nil
}

func reservedReason(name string) string {
	switch strings.ToUpper(name) {
	case "PATH":
		return "use the PATH field"
	case "PS1", "PROMPT":
		return "pick a prompt instead"
	case "EDITOR", "VISUAL":
		return "use Default editor"
	}
	return "the system sets it at login"
}

// ParsePaths reads one folder per line.
func ParsePaths(s string) ([]string, error) {
	lines, err := listLines(s)
	if err != nil {
		return nil, err
	}
	for _, p := range lines {
		if !pathEntryPattern.MatchString(p) || strings.Contains(p, "..") || (strings.HasPrefix(p, "~") && p != "~" && !strings.HasPrefix(p, "~/")) {
			return nil, fmt.Errorf("%q: a folder like /opt/tools/bin or ~/bin", p)
		}
	}
	return lines, nil
}

// shellQuote single-quotes s for bash and zsh.
func shellQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

// bashPrompts and zshPrompts are the prompt choices; "keep" writes none.
// The web app's preview draws the same four.
var bashPrompts = map[string]string{
	"keep":    "",
	"simple":  `PS1='\u@\h:\w\$ '`,
	"minimal": `PS1='\w \$ '`,
	"informative": `__panel_git() { local b; b=$(git branch --show-current 2>/dev/null) && [ -n "$b" ] && printf ' (%s)' "$b"; }
PS1='\[\e[32m\]\u@\h\[\e[0m\]:\[\e[34m\]\w\[\e[33m\]$(__panel_git)\[\e[0m\]\$ '`,
}

var zshPrompts = map[string]string{
	"keep":    "",
	"simple":  `PROMPT='%n@%m:%~%# '`,
	"minimal": `PROMPT='%~ %# '`,
	"informative": `autoload -Uz vcs_info
precmd() { vcs_info }
zstyle ':vcs_info:git:*' formats ' (%b)'
setopt PROMPT_SUBST
PROMPT='%F{green}%n@%m%f:%F{blue}%~%F{yellow}${vcs_info_msg_0_}%f%# '`,
}

// ProfileBlock is the managed block for one shell ("bash" or "zsh").
func ProfileBlock(shell, aliases, env, paths, prompt string) (string, error) {
	al, err := ParseAliases(aliases)
	if err != nil {
		return "", err
	}
	ev, err := ParseEnvVars(env)
	if err != nil {
		return "", err
	}
	ps, err := ParsePaths(paths)
	if err != nil {
		return "", err
	}
	var b strings.Builder
	for _, p := range ps {
		if p == "~" {
			p = "$HOME"
		} else if rest, ok := strings.CutPrefix(p, "~/"); ok {
			p = "$HOME/" + rest
		}
		// Double quotes so $HOME expands; the pattern allows nothing else
		// that is special inside them.
		b.WriteString(`export PATH="` + p + `:$PATH"` + "\n")
	}
	for _, e := range ev {
		b.WriteString("export " + e[0] + "=" + shellQuote(e[1]) + "\n")
	}
	for _, a := range al {
		b.WriteString("alias " + a[0] + "=" + shellQuote(a[1]) + "\n")
	}
	prompts := bashPrompts
	if shell == "zsh" {
		prompts = zshPrompts
	}
	if p := prompts[prompt]; p != "" {
		b.WriteString(p + "\n")
	}
	return b.String(), nil
}

func (pl *planner) shellProfile(s Step) error {
	name, home, err := pl.personHome(s)
	if err != nil {
		return err
	}
	aliases, env, paths := pl.settingString(s, "aliases"), pl.settingString(s, "env"), pl.settingString(s, "path")
	prompt := pl.settingString(s, "prompt")
	for _, sh := range []struct{ shell, file string }{{"bash", ".bashrc"}, {"zsh", ".zshrc"}} {
		body, err := ProfileBlock(sh.shell, aliases, env, paths, prompt)
		if err != nil {
			return errors.New("profile: " + err.Error())
		}
		if err := pl.rcBlock(name, home, sh.file, "profile", body, false, sh.shell == "bash", "aliases, variables and the prompt"); err != nil {
			return err
		}
	}
	if prompt != "keep" {
		if current, _, _, _ := pl.probe.ReadFile(pl.ctx, home+"/.zshrc"); strings.Contains(string(current), blockStart("zsh")) {
			pl.warn("In zsh this prompt replaces the Oh My Zsh theme. Choose keep to use the theme.")
		}
	}
	return nil
}
