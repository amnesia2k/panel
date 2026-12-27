package recipes

import (
	"slices"
	"strings"
)

// StepPostgresInstall installs PostgreSQL: the distribution's package, or
// one major version from PostgreSQL's own repository (PGDG), which it adds
// first. Its version field is a choice input of postgresVersions.
const StepPostgresInstall StepKind = "postgres.install"

// postgresDistribution is the choice that keeps the distribution's package,
// the default: it is what the recipe always installed, and the distribution
// patches it for the life of the release.
const postgresDistribution = "distribution"

// pgdgMajors are the major versions PGDG publishes for current Debian and
// Ubuntu releases. Drop one when PostgreSQL ends its support (five years
// after release: 13 in November 2025), add one each autumn.
var pgdgMajors = []string{"18", "17", "16", "15", "14"}

func knownPostgresVersion(v string) bool {
	return v == postgresDistribution || slices.Contains(pgdgMajors, v)
}

func (pl *planner) postgresInstall(s Step) error {
	version := pl.values[refName(s.Version)].(string)
	if version == postgresDistribution {
		return pl.apt(Step{Kind: StepAptInstall, Packages: []string{"postgresql"}})
	}
	if err := pl.repo(Step{Kind: StepAptRepo, Repo: "pgdg"}); err != nil {
		return err
	}
	return pl.apt(Step{Kind: StepAptInstall, Packages: []string{"postgresql-" + version}})
}

// hasPostgres reports a PostgreSQL server from either source: the
// distribution's postgresql metapackage, or a versioned postgresql-NN
// (PGDG's packages don't pull in the metapackage).
func hasPostgres(installed map[string]bool) bool {
	if installed["postgresql"] {
		return true
	}
	for p, ok := range installed {
		if ok && strings.HasPrefix(p, "postgresql-") && isDigits(strings.TrimPrefix(p, "postgresql-")) {
			return true
		}
	}
	return false
}

func isDigits(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}
