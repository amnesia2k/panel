package explorer

import (
	"context"
	"fmt"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// File jobs are the explorer's long calls (folder sizes, copies between
// file systems, archives, recursive chmod, uploads moved into place). They
// run in the helper with progress and can be cancelled; they are not
// recipe jobs (those run one at a time and are journaled), because they
// change only the files named, as the account in use.
const (
	// maxJobsPerUser running at once, so one tab can't start a hundred du runs.
	maxJobsPerUser = 4
	// jobKeep is how long a finished job's answer is kept for the page.
	jobKeep = 30 * time.Minute
	// jobTimeLimit stops any job that runs this long.
	jobTimeLimit = 2 * time.Hour
	// sizesTimeLimit stops folder sizes: du on a huge tree is never worth more.
	sizesTimeLimit = 10 * time.Minute
)

// fileJob is one running or finished job.
type fileJob struct {
	id, user string
	kind     protocol.FilesJobResultKind
	cancel   context.CancelFunc
	done     atomic.Int64
	total    atomic.Int64
	bytes    atomic.Int64

	mu      sync.Mutex
	state   protocol.FilesJobResultState
	message string
	err     string
	path    string
	sizes   []protocol.FilesSize
	ended   time.Time
}

func (j *fileJob) result() protocol.FilesJobResult {
	j.mu.Lock()
	defer j.mu.Unlock()
	out := protocol.FilesJobResult{
		ID: j.id, Kind: j.kind, State: j.state, Message: j.message, Error: j.err, Path: j.path,
		Done: int(j.done.Load()), Total: int(j.total.Load()), Bytes: int(j.bytes.Load()),
		Sizes: append([]protocol.FilesSize{}, j.sizes...),
	}
	return out
}

func (j *fileJob) finish(message string, err error, canceled bool) {
	j.mu.Lock()
	defer j.mu.Unlock()
	j.ended = time.Now()
	switch {
	case canceled:
		j.state = protocol.FilesJobResultStateCancelled
		j.message = "Stopped."
	case err != nil:
		j.state = protocol.FilesJobResultStateFailed
		j.err = rpcMessage(err)
	default:
		j.state = protocol.FilesJobResultStateSucceeded
		j.message = message
	}
}

// rpcMessage is the text the page shows for an error.
func rpcMessage(err error) string {
	if e, ok := err.(*rpc.Error); ok {
		return e.Message
	}
	return err.Error()
}

type jobRegistry struct {
	mu   sync.Mutex
	jobs map[string]*fileJob
}

// jobFunc does the work; its message says what happened when it succeeds.
type jobFunc func(ctx context.Context, j *fileJob) (message string, err error)

func (r *jobRegistry) start(user string, kind protocol.FilesJobResultKind, limit time.Duration, fn jobFunc) (*fileJob, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.jobs == nil {
		r.jobs = map[string]*fileJob{}
	}
	running := 0
	for id, j := range r.jobs {
		j.mu.Lock()
		state, ended := j.state, j.ended
		j.mu.Unlock()
		if state == protocol.FilesJobResultStateRunning && j.user == user {
			running++
		}
		if state != protocol.FilesJobResultStateRunning && time.Since(ended) > jobKeep {
			delete(r.jobs, id)
		}
	}
	if running >= maxJobsPerUser {
		return nil, rpc.Errorf(protocol.RpcErrorCodeConflict, "You have %d file jobs running already. Wait for one to finish, or stop one.", running)
	}
	ctx, cancel := context.WithTimeout(context.Background(), limit)
	j := &fileJob{id: newID(), user: user, kind: kind, cancel: cancel, state: protocol.FilesJobResultStateRunning}
	r.jobs[j.id] = j
	go func() {
		defer cancel()
		// A bug in one job must not take the whole helper down with it (it
		// is root and serves every other page); the job fails instead.
		defer func() {
			if r := recover(); r != nil {
				j.finish("", fmt.Errorf("the job stopped on an internal error: %v", r), false)
			}
		}()
		message, err := fn(ctx, j)
		j.finish(message, err, ctx.Err() == context.Canceled)
	}()
	return j, nil
}

// get finds the caller's own job.
func (r *jobRegistry) get(user, id string) (*fileJob, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	j, ok := r.jobs[id]
	if !ok || j.user != user {
		return nil, rpc.Errorf(protocol.RpcErrorCodeNotFound, "That file job is gone (finished jobs are kept for 30 minutes).")
	}
	return j, nil
}

// Job reports a job's progress or result.
func (s *Service) Job(_ context.Context, c rpc.Caller, p protocol.FilesJobParams) (protocol.FilesJobResult, error) {
	j, err := s.jobs.get(c.User, p.JobID)
	if err != nil {
		return protocol.FilesJobResult{}, err
	}
	return j.result(), nil
}

// JobCancel stops a running job; what it already did stays done.
func (s *Service) JobCancel(_ context.Context, c rpc.Caller, p protocol.FilesJobParams) (protocol.FilesJobCancelResult, error) {
	j, err := s.jobs.get(c.User, p.JobID)
	if err != nil {
		return protocol.FilesJobCancelResult{}, err
	}
	j.mu.Lock()
	running := j.state == protocol.FilesJobResultStateRunning
	j.mu.Unlock()
	j.cancel()
	return protocol.FilesJobCancelResult{Cancelled: running}, nil
}

// sortSizes puts the biggest first, as du | sort -h shows them reversed.
func sortSizes(sizes []protocol.FilesSize) {
	sort.SliceStable(sizes, func(a, b int) bool { return sizes[a].Size > sizes[b].Size })
}
