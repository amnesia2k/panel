package databases

import (
	"testing"
	"time"

	"panel/helper/internal/jobs"
	"panel/helper/internal/protocol"
)

func TestInstalledFromJournal(t *testing.T) {
	at := func(m int) time.Time { return time.Date(2026, 12, 1, 0, m, 0, 0, time.UTC) }
	list := []*jobs.Job{
		{ID: "a", RecipeID: "postgresql", State: jobs.StateSucceeded, StartedAt: at(1)},
		{ID: "b", RecipeID: "redis", State: jobs.StateSucceeded, StartedAt: at(2)},
		{ID: "c", RecipeID: "redis", UndoOf: "b", State: jobs.StateSucceeded, StartedAt: at(3)},
		{ID: "d", RecipeID: "mariadb", State: jobs.StateFailed, StartedAt: at(4)},
		{ID: "e", RecipeID: "node", State: jobs.StateSucceeded, StartedAt: at(5)},
	}
	got := installedFrom(list)
	if !got[protocol.DatabaseEnginePostgresql] || got[protocol.DatabaseEngineRedis] || got[protocol.DatabaseEngineMariadb] || len(got) != 1 {
		t.Fatalf("got %v", got)
	}
}
