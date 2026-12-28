package terminal

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	// recordingsDir is under the state folder: root only (0700), files 0600.
	recordingsDir = "recordings"
	// RecordingKeep is how long recordings are kept (PLAN.md 5.12.4).
	RecordingKeep = 30 * 24 * time.Hour
	// maxRecordingBytes stops one recording from filling the disk (a
	// `yes` left running); the file says where it stopped.
	maxRecordingBytes = 100 << 20
)

// recorder writes one terminal's output as an asciinema v2 .cast file:
// a JSON header line, then [seconds, "o", text] for output and
// [seconds, "r", "COLSxROWS"] for resizes. Keystrokes aren't written; what
// the shell echoes is output, which is why recording is off by default.
type recorder struct {
	mu      sync.Mutex
	w       io.WriteCloser
	start   time.Time
	written int64
	stopped bool
	// pending holds a split UTF-8 sequence until the rest arrives: JSON
	// strings must be valid text.
	pending []byte
}

type castHeader struct {
	Version   int               `json:"version"`
	Width     int               `json:"width"`
	Height    int               `json:"height"`
	Timestamp int64             `json:"timestamp"`
	Title     string            `json:"title,omitempty"`
	Env       map[string]string `json:"env"`
}

func newRecorder(w io.WriteCloser, start time.Time, cols, rows int, shell, title string) (*recorder, error) {
	r := &recorder{w: w, start: start}
	h, err := json.Marshal(castHeader{Version: 2, Width: cols, Height: rows, Timestamp: start.Unix(), Title: title,
		Env: map[string]string{"TERM": termName, "SHELL": shell}})
	if err != nil {
		return nil, err
	}
	if err := r.line(h); err != nil {
		return nil, err
	}
	return r, nil
}

// openRecording creates the file for a new terminal.
func openRecording(stateDir string, start time.Time, user, id string) (io.WriteCloser, string, error) {
	dir := filepath.Join(stateDir, recordingsDir)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, "", err
	}
	name := fmt.Sprintf("%s-%s-%s.cast", start.UTC().Format("20060102T150405Z"), user, id[:8])
	p := filepath.Join(dir, name)
	f, err := os.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600) // #nosec G304 -- our folder, a name we built
	if err != nil {
		return nil, "", err
	}
	return f, p, nil
}

func (r *recorder) line(b []byte) error {
	b = append(b, '\n')
	n, err := r.w.Write(b)
	r.written += int64(n)
	return err
}

func (r *recorder) event(at time.Time, kind string, data string) {
	if r.stopped {
		return
	}
	ev, err := json.Marshal([]any{roundSeconds(at.Sub(r.start)), kind, data})
	if err != nil {
		return
	}
	if r.written+int64(len(ev)) > maxRecordingBytes {
		r.stopped = true
		note, _ := json.Marshal([]any{roundSeconds(at.Sub(r.start)), "o", "\r\n[Panel: recording stopped at its 100 MiB limit]\r\n"})
		_ = r.line(note)
		return
	}
	if r.line(ev) != nil {
		r.stopped = true
	}
}

func roundSeconds(d time.Duration) float64 {
	return float64(d.Microseconds()) / 1e6
}

// Output records bytes the terminal showed.
func (r *recorder) Output(at time.Time, p []byte) {
	r.mu.Lock()
	defer r.mu.Unlock()
	data := append(r.pending, p...)
	cut := completeUTF8(data)
	r.pending = append([]byte(nil), data[cut:]...)
	if cut > 0 {
		r.event(at, "o", strings.ToValidUTF8(string(data[:cut]), "\uFFFD"))
	}
}

// Resize records a new window size.
func (r *recorder) Resize(at time.Time, cols, rows int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.event(at, "r", fmt.Sprintf("%dx%d", cols, rows))
}

// Close ends the file.
func (r *recorder) Close() {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.pending) > 0 {
		r.event(time.Now(), "o", strings.ToValidUTF8(string(r.pending), "\uFFFD"))
		r.pending = nil
	}
	_ = r.w.Close()
}

// completeUTF8 is how much of b ends on a whole UTF-8 character: a
// sequence cut at the end of a read waits for the next.
func completeUTF8(b []byte) int {
	for back := 1; back <= 3 && back <= len(b); back++ {
		c := b[len(b)-back]
		if c&0xC0 == 0x80 {
			continue // a continuation byte: keep looking for the start
		}
		if c < 0x80 {
			return len(b)
		}
		need := 2
		switch {
		case c&0xF8 == 0xF0:
			need = 4
		case c&0xF0 == 0xE0:
			need = 3
		}
		if back < need {
			return len(b) - back
		}
		return len(b)
	}
	return len(b)
}

// pruneRecordings deletes recordings older than keep.
func pruneRecordings(stateDir string, now time.Time, keep time.Duration) int {
	dir := filepath.Join(stateDir, recordingsDir)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return 0
	}
	n := 0
	for _, e := range entries {
		if !strings.HasSuffix(e.Name(), ".cast") || !e.Type().IsRegular() {
			continue
		}
		info, err := e.Info()
		if err != nil || now.Sub(info.ModTime()) <= keep {
			continue
		}
		if os.Remove(filepath.Join(dir, e.Name())) == nil {
			n++
		}
	}
	return n
}
