package recipes

import (
	"context"
	"errors"
	"io"
	"strings"
	"testing"
)

// htop3rc is what htop 3.2 writes, shortened.
const htop3rc = `# Beware! This file is rewritten by htop when settings are changed in the interface.
htop_version=3.2.2
config_reader_min_version=3
fields=0 48 17 18 38 39 40 2 46 47 49 1
hide_kernel_threads=1
hide_userland_threads=0
show_program_path=1
color_scheme=0
delay=15
header_layout=two_50_50
column_meters_0=LeftCPUs Memory Swap
column_meter_modes_0=1 1 1
column_meters_1=RightCPUs Tasks LoadAverage Uptime
column_meter_modes_1=1 2 2 2
tree_view=0
screen:Main=PID USER PRIORITY NICE M_VIRT M_RESIDENT M_SHARE STATE PERCENT_CPU PERCENT_MEM TIME Command
.sort_key=PERCENT_CPU
.tree_view=0
screen:I/O=PID USER IO_PRIORITY IO_RATE Command
.tree_view=0
`

// htop2rc is htop 2's layout: left_ and right_meters, no screens.
const htop2rc = `fields=0 48 17 18 38 39 40 2 46 47 49 1
tree_view=0
left_meters=LeftCPUs Memory Swap
left_meter_modes=1 1 1
right_meters=RightCPUs Tasks LoadAverage Uptime
right_meter_modes=1 2 2 2
`

func TestMergeHtoprcKeepsEverythingElse(t *testing.T) {
	got, err := MergeHtoprc(htop3rc, map[string]string{"tree_view": "1", "show_program_path": "0", "highlight_base_name": "1"}, "minimal", "compact")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"# Beware!", "htop_version=3.2.2", ".sort_key=PERCENT_CPU", "hide_kernel_threads=1",
		"show_program_path=0", "tree_view=1", "fields=0 48 46 47 49 1",
		"screen:Main=PID USER PERCENT_CPU PERCENT_MEM TIME Command",
		"column_meters_0=CPU Memory Swap", "column_meter_modes_1=2 2 2",
		// A screen other than Main keeps its own columns and tree setting.
		"screen:I/O=PID USER IO_PRIORITY IO_RATE Command",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in:\n%s", want, got)
		}
	}
	main, io, _ := strings.Cut(got, "screen:I/O")
	if !strings.Contains(main, ".tree_view=1") || !strings.Contains(io, ".tree_view=0") {
		t.Errorf("per-screen tree view:\n%s", got)
	}
	// A key the file lacks goes before the first screen, so it stays global.
	if strings.Index(got, "highlight_base_name=1") > strings.Index(got, "screen:Main") {
		t.Errorf("new key after a screen:\n%s", got)
	}
	if !strings.HasSuffix(got, "\n") || strings.HasSuffix(got, "\n\n") {
		t.Errorf("ending %q", got[len(got)-10:])
	}
}

func TestMergeHtoprcUsesTheFormTheFileHas(t *testing.T) {
	got, err := MergeHtoprc(htop2rc, nil, "minimal", "parent")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(got, "left_meters=CPU Memory Swap") || !strings.Contains(got, "right_meter_modes=2 2 2") ||
		strings.Contains(got, "column_meters") || strings.Contains(got, "screen:") || !strings.Contains(got, "fields=0 3 48 46 47 39 49 1") {
		t.Fatalf("htop 2 file:\n%s", got)
	}
	if same, _ := MergeHtoprc(htop2rc, nil, "", ""); same != htop2rc {
		t.Errorf("nothing chosen changed the file:\n%s", same)
	}
}

func TestMergeHtoprcRefusesWhatHtopDidntWrite(t *testing.T) {
	for name, text := range map[string]string{
		"not key=value": "root:x:0:0:root:/root:/bin/bash\n",
		"binary":        "a=\x00b\n",
		"too big":       strings.Repeat("a=b\n", maxHtoprc),
	} {
		if _, err := MergeHtoprc(text, map[string]string{"delay": "10"}, "", ""); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if _, err := MergeHtoprc("delay=15\n", nil, "standard", ""); err == nil {
		t.Error("meters without a meter line: accepted")
	}
	if _, err := MergeHtoprc("delay=15\n", nil, "", "standard"); err == nil {
		t.Error("columns without a column line: accepted")
	}
}

func htopInputs(over map[string]any) map[string]any {
	in := map[string]any{"user": "alice"}
	for k, v := range over {
		in[k] = v
	}
	return in
}

func TestHtopConfigNeedsTheFileHtopWrites(t *testing.T) {
	m := newTermMachine()
	_, err := plan(t, "htop-config", htopInputs(map[string]any{"tree_view": "on"}), m)
	var blocked *BlockedError
	if !errors.As(err, &blocked) || !strings.Contains(blocked.Reason, "quit it with q") {
		t.Fatalf("err %v", err)
	}
}

func TestHtopConfigWritesAsTheAccountAndUndoes(t *testing.T) {
	m := newTermMachine()
	file := "/home/alice/" + htoprcPath
	m.files[file] = htop3rc
	p, err := plan(t, "htop-config", htopInputs(map[string]any{"tree_view": "on", "delay": "2", "color_scheme": "light-terminal"}), m)
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Changes) != 1 || p.Changes[0].Kind != StepHtopConfig || len(p.Warnings) == 0 {
		t.Fatalf("plan %+v", p)
	}
	rec := &recorder{}
	a := &Applier{Exec: rec, Probe: m}
	undo, err := a.Apply(context.Background(), p.Changes[0], io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if len(rec.argv) != 1 || rec.argv[0][0] != "as:alice" || rec.argv[0][1] != bashBin {
		t.Fatalf("ran %v", rec.argv)
	}
	if w := rec.stdin[0]; !strings.Contains(w, "delay=20") || !strings.Contains(w, "color_scheme=3") || !strings.Contains(w, ".sort_key=PERCENT_CPU") {
		t.Fatalf("wrote:\n%s", w)
	}
	if err := a.Revert(context.Background(), undo, io.Discard); err != nil || rec.stdin[1] != htop3rc {
		t.Fatalf("undo %v, wrote %q", err, rec.stdin)
	}

	// htop saved its settings between the preview and the apply.
	m.files[file] = htop3rc + "find_comm_in_cmdline=1\n"
	if _, err := a.Apply(context.Background(), p.Changes[0], io.Discard); err == nil || !strings.Contains(err.Error(), "preview again") {
		t.Fatalf("stale apply: %v", err)
	}

	m.files[file] = htop3rc
	if p, _ := plan(t, "htop-config", htopInputs(map[string]any{"delay": "1.5", "hide_kernel_threads": "on"}), m); len(p.Changes) != 0 {
		t.Fatalf("already set: %+v", p.Changes)
	}
}

func TestHtopConfigRefusesRoot(t *testing.T) {
	m := newTermMachine()
	if _, err := plan(t, "htop-config", map[string]any{"user": "root", "tree_view": "on"}, m); err == nil {
		t.Fatal("root accepted")
	}
}
