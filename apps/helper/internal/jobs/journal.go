package jobs

import (
	"bufio"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"sort"
	"sync"
	"time"
)

// Journal is the change journal: every job's inputs, steps, undo actions
// and result, as JSON lines in a root-only file. A job is written again on
// every step change; the last line for an id is its current state.
//
// Inputs are stored as given. No input type holds a secret today; when one
// does (a password), it must be left out of the journal.
type Journal struct {
	Path string
	mu   sync.Mutex
}

// maxJournalLine guards the reader against a corrupt or hostile line.
// A job with backups of several drop-in files stays far below it.
const maxJournalLine = 4 << 20

// OpenJournal opens the journal and marks jobs that were running when the
// helper last stopped as interrupted, so they never look like they still run.
func OpenJournal(path string, now time.Time) (*Journal, error) {
	j := &Journal{Path: path}
	jobs, err := j.readAll()
	if err != nil {
		return nil, err
	}
	for _, job := range jobs {
		if job.State != StateRunning {
			continue
		}
		job.State = StateInterrupted
		job.Error = "The helper stopped while this job was running. Check the steps marked running or done; their undo actions are listed."
		t := now.UTC()
		job.FinishedAt = &t
		if err := j.Write(job); err != nil {
			return nil, err
		}
	}
	return j, nil
}

// Write appends the job's current state.
func (j *Journal) Write(job *Job) error {
	line, err := json.Marshal(job)
	if err != nil {
		return err
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	// #nosec G304 -- the path is the helper's own state directory.
	f, err := os.OpenFile(j.Path, os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.Write(append(line, '\n')); err != nil {
		_ = f.Close()
		return err
	}
	// Synced: the point of the journal is to be right after a power cut.
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return err
	}
	return f.Close()
}

// Find returns the latest state of one job.
func (j *Journal) Find(id string) (*Job, bool) {
	jobs, err := j.readAll()
	if err != nil {
		return nil, false
	}
	job, ok := jobs[id]
	return job, ok
}

// List returns up to limit jobs, newest first.
func (j *Journal) List(limit int) ([]*Job, error) {
	jobs, err := j.readAll()
	if err != nil {
		return nil, err
	}
	out := make([]*Job, 0, len(jobs))
	for _, job := range jobs {
		out = append(out, job)
	}
	sort.Slice(out, func(a, b int) bool { return out[a].StartedAt.After(out[b].StartedAt) })
	if len(out) > limit {
		out = out[:limit]
	}
	return out, nil
}

// readAll folds the journal into the latest state per job. A line that
// doesn't parse (a write cut off by a crash) is skipped, not fatal.
func (j *Journal) readAll() (map[string]*Job, error) {
	j.mu.Lock()
	defer j.mu.Unlock()
	out := map[string]*Job{}
	f, err := os.Open(j.Path)
	if errors.Is(err, fs.ErrNotExist) {
		return out, nil
	}
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64<<10), maxJournalLine)
	for sc.Scan() {
		var job Job
		if json.Unmarshal(sc.Bytes(), &job) != nil || job.ID == "" {
			continue
		}
		out[job.ID] = &job
	}
	return out, sc.Err()
}
