package databases

import (
	"sort"

	"panel/helper/internal/jobs"
	"panel/helper/internal/protocol"
)

// recipeEngines are the recipes that install a database engine.
var recipeEngines = map[string]protocol.DatabaseEngine{
	"postgresql": protocol.DatabaseEnginePostgresql,
	"mariadb":    protocol.DatabaseEngineMariadb,
	"mysql":      protocol.DatabaseEngineMysql,
	"redis":      protocol.DatabaseEngineRedis,
	"valkey":     protocol.DatabaseEngineValkey,
	"mongodb":    protocol.DatabaseEngineMongodb,
	"memcached":  protocol.DatabaseEngineMemcached,
	// Phase 7.5: from the vendors' repositories.
	"clickhouse":    protocol.DatabaseEngineClickhouse,
	"elasticsearch": protocol.DatabaseEngineElasticsearch,
	"opensearch":    protocol.DatabaseEngineOpensearch,
	"couchdb":       protocol.DatabaseEngineCouchdb,
	"influxdb":      protocol.DatabaseEngineInfluxdb,
	"neo4j":         protocol.DatabaseEngineNeo4J,
}

// journalJobs bounds the journal read: far more jobs than a server sees.
const journalJobs = 100000

// PanelInstalled reads the change journal: an engine counts when its
// recipe's job succeeded and no later undo of that job succeeded.
func PanelInstalled(j *jobs.Journal) map[protocol.DatabaseEngine]bool {
	list, err := j.List(journalJobs)
	if err != nil {
		return map[protocol.DatabaseEngine]bool{}
	}
	return installedFrom(list)
}

func installedFrom(list []*jobs.Job) map[protocol.DatabaseEngine]bool {
	sort.Slice(list, func(a, b int) bool { return list[a].StartedAt.Before(list[b].StartedAt) })
	undone := map[string]bool{}
	for _, job := range list {
		if job.UndoOf != "" && job.State == jobs.StateSucceeded {
			undone[job.UndoOf] = true
		}
	}
	out := map[protocol.DatabaseEngine]bool{}
	for _, job := range list {
		if eng, ok := recipeEngines[job.RecipeID]; ok && job.UndoOf == "" && job.State == jobs.StateSucceeded && !undone[job.ID] {
			out[eng] = true
		}
	}
	return out
}
