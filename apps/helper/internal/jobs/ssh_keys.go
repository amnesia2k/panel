package jobs

import (
	"slices"
	"sort"

	"panel/helper/internal/recipes"
)

// sshKeyJobs is how many recent jobs AddedSSHKeys reads: far more than a
// server collects in years of key changes, and a bound on the read.
const sshKeyJobs = 5000

// AddedSSHKeys lists the keys (type and body) the panel added to user's
// authorized_keys: an ssh.key step that ran in a job that succeeded and
// wasn't undone. The keys list marks them, and removing one needs no typed
// confirmation.
func (j *Journal) AddedSSHKeys(user string) ([]string, error) {
	list, err := j.List(sshKeyJobs)
	if err != nil {
		return nil, err
	}
	return addedSSHKeys(list, user), nil
}

func addedSSHKeys(list []*Job, user string) []string {
	sort.Slice(list, func(a, b int) bool { return list[a].StartedAt.Before(list[b].StartedAt) })
	undone := map[string]bool{}
	for _, job := range list {
		if job.UndoOf != "" && job.State == StateSucceeded {
			undone[job.UndoOf] = true
		}
	}
	var out []string
	for _, job := range list {
		if job.UndoOf != "" || job.State != StateSucceeded || undone[job.ID] || job.Inputs["username"] != user {
			continue
		}
		if !slices.ContainsFunc(job.Steps, func(s Step) bool { return s.Kind == string(recipes.StepSSHKey) && s.State == StepDone }) {
			continue
		}
		for _, v := range job.Inputs {
			if s, ok := v.(string); ok {
				if id := recipes.KeyID(s); id != "" && !slices.Contains(out, id) {
					out = append(out, id)
				}
			}
		}
	}
	return out
}
