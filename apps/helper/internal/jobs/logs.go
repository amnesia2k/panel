package jobs

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

// keptLogs is how many finished jobs keep their output on disk: a few
// months of deploys, a few MB.
const keptLogs = 300

// jobIDPattern is what newID makes; nothing else is read or written.
var jobIDPattern = regexp.MustCompile(`^[0-9]{8}-[0-9]{6}-[0-9a-f]{6}$`)

// saveLog writes a finished job's output to LogDir (root-only), so a deploy's
// log is still there after the helper restarts, and prunes the oldest.
func (r *Runner) saveLog(job *Job) error {
	if r.LogDir == "" || !jobIDPattern.MatchString(job.ID) {
		return nil
	}
	if err := os.MkdirAll(r.LogDir, 0o700); err != nil {
		return err
	}
	lines, _ := job.output.Since(0)
	b, err := json.Marshal(lines)
	if err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(r.LogDir, job.ID+".json"), b, 0o600); err != nil {
		return err
	}
	return pruneLogs(r.LogDir)
}

func pruneLogs(dir string) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	var names []string
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".json") && jobIDPattern.MatchString(strings.TrimSuffix(e.Name(), ".json")) {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names) // ids sort by time
	for len(names) > keptLogs {
		_ = os.Remove(filepath.Join(dir, names[0]))
		names = names[1:]
	}
	return nil
}

// loadLog reads a saved job's output after seq.
func (r *Runner) loadLog(id string, after int) ([]Line, int) {
	if r.LogDir == "" || !jobIDPattern.MatchString(id) {
		return nil, 0
	}
	b, err := os.ReadFile(filepath.Join(r.LogDir, id+".json")) // #nosec G304 -- id is checked against jobIDPattern.
	if errors.Is(err, fs.ErrNotExist) || err != nil {
		return nil, 0
	}
	var lines []Line
	if json.Unmarshal(b, &lines) != nil {
		return nil, 0
	}
	out := []Line{}
	next := after
	for _, l := range lines {
		if l.Seq > after {
			out = append(out, l)
		}
		if l.Seq > next {
			next = l.Seq
		}
	}
	return out, next
}
