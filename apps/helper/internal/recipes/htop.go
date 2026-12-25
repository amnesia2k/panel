package recipes

import (
	"context"
	"errors"
	"fmt"
	"io"
	"maps"
	"slices"
	"strings"
	"unicode/utf8"
)

// htop settings as a form (Tools › htop). htop keeps its settings in
// ~/.config/htop/htoprc and rewrites the whole file itself when it quits,
// in a format that has changed between versions (htop 2 has left_meters,
// htop 3 column_meters_0 and per-screen lines). So the step never writes
// the file from scratch: it changes only the keys it knows, in the form the
// file already uses, and keeps every other line where it was. A file that
// doesn't exist yet is left for htop to write first.

const (
	// StepHtopConfig sets known keys in an account's htoprc, written as
	// that account.
	StepHtopConfig StepKind = "htop.config"

	undoHtopConfig = "htop.config"

	htoprcPath = ".config/htop/htoprc"
	// maxHtoprc is far above a real htoprc (about 2 KB): anything bigger
	// isn't one, and is refused rather than shown in the plan.
	maxHtoprc = 64 << 10
	htopKeep  = "keep"
)

// htopToggles are the on/off keys, the same in htop 2 and 3.
var htopToggles = []string{"tree_view", "show_program_path", "hide_userland_threads", "hide_kernel_threads", "highlight_base_name"}

// htopColors maps the form's names to htop's color_scheme numbers.
var htopColors = map[string]string{
	"default": "0", "monochrome": "1", "black-on-white": "2", "light-terminal": "3",
	"midnight": "4", "black-night": "5", "broken-gray": "6",
}

// htopDelays maps seconds to htop's delay, in tenths of a second.
var htopDelays = map[string]string{"0.5": "5", "1": "10", "1.5": "15", "2": "20", "3": "30", "5": "50"}

// htopMeterSet is the two header columns: meter names and their modes
// (1 bar, 2 text). The names exist in htop 2 and 3 alike.
type htopMeterSet struct{ left, leftModes, right, rightModes string }

var htopMeters = map[string]htopMeterSet{
	// htop's own default.
	"standard": {"LeftCPUs Memory Swap", "1 1 1", "RightCPUs Tasks LoadAverage Uptime", "1 2 2 2"},
	// One CPU bar for the average, so a 32-core server fits in a phone's terminal.
	"minimal": {"CPU Memory Swap", "1 1 1", "Tasks LoadAverage Uptime", "2 2 2"},
}

// htopColumnSet is one column layout in both forms htop reads: the numbers
// of the old fields= line (htop writes them the same way in 2 and 3) and
// the names of htop 3's screen:Main= line.
type htopColumnSet struct{ ids, names string }

var htopColumns = map[string]htopColumnSet{
	// htop's own default.
	"standard": {"0 48 17 18 38 39 40 2 46 47 49 1", "PID USER PRIORITY NICE M_VIRT M_RESIDENT M_SHARE STATE PERCENT_CPU PERCENT_MEM TIME Command"},
	"compact":  {"0 48 46 47 49 1", "PID USER PERCENT_CPU PERCENT_MEM TIME Command"},
	// The parent's PID next to each process, for finding what started it.
	"parent": {"0 3 48 46 47 39 49 1", "PID PPID USER PERCENT_CPU PERCENT_MEM M_RESIDENT TIME Command"},
}

func init() {
	settings := map[string]InputType{"color_scheme": InputChoice, "delay": InputChoice, "meters": InputChoice, "columns": InputChoice}
	toggle := func(o string) bool { return o == htopKeep || o == "on" || o == "off" }
	for _, k := range htopToggles {
		settings[k] = InputChoice
		terminalOptions[k] = toggle
	}
	withKeep := func(m map[string]string) func(string) bool {
		return func(o string) bool { _, ok := m[o]; return ok || o == htopKeep }
	}
	terminalOptions["color_scheme"] = withKeep(htopColors)
	terminalOptions["delay"] = withKeep(htopDelays)
	terminalOptions["meters"] = func(o string) bool { _, ok := htopMeters[o]; return ok || o == htopKeep }
	terminalOptions["columns"] = func(o string) bool { _, ok := htopColumns[o]; return ok || o == htopKeep }
	terminalFields[StepHtopConfig] = []string{"user", "settings"}
	terminalSettings[StepHtopConfig] = settings
	// terminal.go's init copies terminalFields too; init order between
	// files isn't something to lean on.
	allowedFields[StepHtopConfig] = terminalFields[StepHtopConfig]
}

// htopChoices turns the form into the htoprc edits: plain keys to values,
// plus the layout presets ("" when kept).
type htopChoices struct {
	keys    map[string]string
	meters  string
	columns string
}

func (pl *planner) htopChoices(s Step) htopChoices {
	c := htopChoices{keys: map[string]string{}}
	for _, k := range htopToggles {
		switch pl.settingString(s, k) {
		case "on":
			c.keys[k] = "1"
		case "off":
			c.keys[k] = "0"
		}
	}
	if v, ok := htopColors[pl.settingString(s, "color_scheme")]; ok {
		c.keys["color_scheme"] = v
	}
	if v, ok := htopDelays[pl.settingString(s, "delay")]; ok {
		c.keys["delay"] = v
	}
	if m := pl.settingString(s, "meters"); m != htopKeep {
		c.meters = m
	}
	if m := pl.settingString(s, "columns"); m != htopKeep {
		c.columns = m
	}
	return c
}

func (pl *planner) htopConfig(s Step) error {
	name, home, err := pl.personHome(s)
	if err != nil {
		return err
	}
	full := home + "/" + htoprcPath
	current, _, exists, err := pl.probe.ReadFile(pl.ctx, full)
	if err != nil {
		return err
	}
	if !exists {
		return &BlockedError{Reason: name + " has no htop settings file yet. Open htop once as " + name +
			" and quit it with q: htop writes ~/" + htoprcPath + " then, in the format its version reads. Then come back."}
	}
	choices := pl.htopChoices(s)
	next, err := MergeHtoprc(string(current), choices.keys, choices.meters, choices.columns)
	if err != nil {
		return &BlockedError{Reason: "~/" + htoprcPath + ": " + err.Error()}
	}
	if next == string(current) {
		pl.unchanged(name + "'s htop settings already match")
		return nil
	}
	prev := string(current)
	pl.change(Change{Kind: StepHtopConfig, User: name, Path: full, Content: next, Previous: &prev,
		Summary: "Change " + name + "'s htop settings in ~/" + htoprcPath + " (every other line is kept; undo puts the old file back)"})
	pl.warn("Quit htop first if " + name + " has it open: htop saves its own settings when it quits, over these.")
	return nil
}

// MergeHtoprc sets keys in an htoprc without touching any other line.
// meters and columns name a preset, or are empty to leave the layout alone;
// they are written in whichever form the file already has, and refused when
// it has neither (it isn't a file htop wrote).
func MergeHtoprc(current string, keys map[string]string, meters, columns string) (string, error) {
	if len(current) > maxHtoprc || !utf8.ValidString(current) || strings.ContainsRune(current, 0) {
		return "", errors.New("this isn't a file htop wrote")
	}
	lines := strings.Split(current, "\n")
	for i, line := range lines {
		t := strings.TrimSpace(line)
		if t == "" || strings.HasPrefix(t, "#") {
			continue
		}
		if !strings.Contains(t, "=") {
			return "", fmt.Errorf("line %d isn't key=value, so this isn't a file htop wrote", i+1)
		}
	}
	h := htoprc{lines: lines}
	set := map[string]string{}
	maps.Copy(set, keys)
	if columns != "" {
		cols, ok := htopColumns[columns]
		if !ok {
			return "", fmt.Errorf("no column layout %q", columns)
		}
		hasFields, hasScreen := h.has("fields"), h.has("screen:Main")
		if !hasFields && !hasScreen {
			return "", errors.New("it has no column list. Open htop, quit it with q, and try again")
		}
		if hasFields {
			set["fields"] = cols.ids
		}
		if hasScreen {
			set["screen:Main"] = cols.names
		}
	}
	if meters != "" {
		m, ok := htopMeters[meters]
		if !ok {
			return "", fmt.Errorf("no header layout %q", meters)
		}
		switch {
		case h.has("column_meters_0"):
			// htop 3: the presets fill two columns.
			set["column_meters_0"], set["column_meter_modes_0"] = m.left, m.leftModes
			set["column_meters_1"], set["column_meter_modes_1"] = m.right, m.rightModes
			if h.has("header_layout") {
				set["header_layout"] = "two_50_50"
			}
		case h.has("left_meters"):
			set["left_meters"], set["left_meter_modes"] = m.left, m.leftModes
			set["right_meters"], set["right_meter_modes"] = m.right, m.rightModes
		default:
			return "", errors.New("it has no header meters. Open htop, quit it with q, and try again")
		}
	}
	for _, k := range slices.Sorted(maps.Keys(set)) {
		h.set(k, set[k])
	}
	// htop 3 keeps tree view per screen too (".tree_view=" under
	// screen:Main), and that one wins over the global key.
	if v, ok := keys["tree_view"]; ok {
		h.setInMainScreen(".tree_view", v)
	}
	return strings.Join(h.lines, "\n"), nil
}

type htoprc struct{ lines []string }

func lineKey(line string) string {
	k, _, _ := strings.Cut(strings.TrimSpace(line), "=")
	return k
}

func (h *htoprc) has(key string) bool {
	return slices.ContainsFunc(h.lines, func(l string) bool { return lineKey(l) == key })
}

// set replaces every line of key, or adds one before the first screen
// (keys after a screen: line would belong to it) or at the end.
func (h *htoprc) set(key, value string) {
	found := false
	for i, l := range h.lines {
		if lineKey(l) == key {
			h.lines[i] = key + "=" + value
			found = true
		}
	}
	if found {
		return
	}
	at := slices.IndexFunc(h.lines, func(l string) bool { return strings.HasPrefix(l, "screen:") })
	if at < 0 {
		at = len(h.lines)
		// Before the final empty string a trailing newline leaves.
		if at > 0 && h.lines[at-1] == "" {
			at--
		}
	}
	h.lines = slices.Insert(h.lines, at, key+"="+value)
}

// setInMainScreen sets a per-screen key (".tree_view") of screen:Main, if
// that screen has the key.
func (h *htoprc) setInMainScreen(key, value string) {
	in := false
	for i, l := range h.lines {
		switch {
		case strings.HasPrefix(l, "screen:"):
			in = lineKey(l) == "screen:Main"
		case in && lineKey(l) == key:
			h.lines[i] = key + "=" + value
		}
	}
}

// htopWriteScript writes the htoprc from stdin as the account: through a
// link (a dotfiles manager keeps it elsewhere), next to the real file and
// renamed over it, keeping its mode. Run as the account, a planted link can
// only lead where the account could write anyway.
const htopWriteScript = `set -eu
f="$HOME/` + htoprcPath + `"
t=$(readlink -f -- "$f")
d=$(dirname -- "$t")
tmp=$(mktemp -- "$d/.htoprc.panel-XXXXXX")
trap 'rm -f -- "$tmp"' EXIT
cat >"$tmp"
chmod --reference="$t" -- "$tmp" 2>/dev/null || chmod 0644 -- "$tmp"
mv -f -- "$tmp" "$t"
trap - EXIT
`

func (a *Applier) applyHtop(ctx context.Context, c Change, out io.Writer) (Undo, error) {
	current, mode, exists, err := a.Probe.ReadFile(ctx, c.Path)
	if err != nil {
		return Undo{}, err
	}
	if !exists || c.Previous == nil || string(current) != *c.Previous {
		// htop rewrote it after the preview: writing now would throw away
		// what it saved, so the person previews again instead.
		return Undo{}, fmt.Errorf("%s changed since the preview (htop saves it when it quits). Quit htop and preview again", c.Path)
	}
	backup, err := a.Exec.Backup(c.Path, current, mode)
	if err != nil {
		return Undo{}, fmt.Errorf("back up %s: %w", c.Path, err)
	}
	prev := string(current)
	undo := Undo{Kind: undoHtopConfig, User: c.User, Path: c.Path, Previous: &prev, Backup: backup,
		Summary: "Put " + c.User + "'s previous htop settings back"}
	_, _ = fmt.Fprintf(out, "Writing %s as %s\n", c.Path, c.User)
	return undo, a.Exec.RunAs(ctx, c.User, []string{bashBin, "-c", htopWriteScript}, []byte(c.Content), out)
}

func (a *Applier) revertHtop(ctx context.Context, u Undo, out io.Writer) error {
	if u.Previous == nil {
		return errors.New("the previous htop settings weren't kept")
	}
	_, _ = fmt.Fprintf(out, "Restoring %s as %s\n", u.Path, u.User)
	return a.Exec.RunAs(ctx, u.User, []string{bashBin, "-c", htopWriteScript}, []byte(*u.Previous), out)
}
