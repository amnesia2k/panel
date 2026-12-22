package jobs

import (
	"fmt"
	"strings"
	"sync"
	"unicode/utf8"
)

// Line is one line of job output. Seq counts from 1 and never repeats, so a
// client polling with "after" never misses or duplicates a line.
type Line struct {
	Seq  int    `json:"seq"`
	Text string `json:"text"`
}

const (
	// maxLines kept per job. A big apt install prints a few hundred; older
	// lines are dropped first and the client sees the gap in Seq.
	maxLines = 5000
	// maxLineBytes cuts runaway lines (a progress bar without newlines).
	maxLineBytes = 4096
)

// Output collects a job's command output line by line. It is an io.Writer
// that is safe for concurrent use (stdout and stderr write at once).
type Output struct {
	mu      sync.Mutex
	lines   []Line
	next    int
	partial strings.Builder
}

// NewOutput returns an empty buffer.
func NewOutput() *Output {
	return &Output{next: 1}
}

// Write splits p into lines. A carriage return (progress redraws) keeps
// only what follows it, like a terminal would show.
func (o *Output) Write(p []byte) (int, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	for _, b := range string(p) {
		switch b {
		case '\n':
			o.flushLocked()
		case '\r':
			o.partial.Reset()
		default:
			if o.partial.Len() < maxLineBytes {
				o.partial.WriteRune(b)
			}
		}
	}
	return len(p), nil
}

// Printf adds a line of the job's own narration.
func (o *Output) Printf(format string, args ...any) {
	if o == nil {
		return
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	o.flushLocked() // finish any command output first
	o.appendLocked(fmt.Sprintf(format, args...))
}

func (o *Output) flushLocked() {
	if o.partial.Len() == 0 {
		return
	}
	o.appendLocked(o.partial.String())
	o.partial.Reset()
}

func (o *Output) appendLocked(text string) {
	if !utf8.ValidString(text) {
		text = strings.ToValidUTF8(text, "?")
	}
	o.lines = append(o.lines, Line{Seq: o.next, Text: text})
	o.next++
	if len(o.lines) > maxLines {
		o.lines = append([]Line(nil), o.lines[len(o.lines)-maxLines:]...)
	}
}

// Since returns the lines with Seq > after, and the Seq to ask after next.
func (o *Output) Since(after int) ([]Line, int) {
	if o == nil {
		return nil, after
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	out := []Line{}
	for _, l := range o.lines {
		if l.Seq > after {
			out = append(out, l)
		}
	}
	return out, o.next - 1
}
