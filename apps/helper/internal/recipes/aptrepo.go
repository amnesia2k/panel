package recipes

import (
	_ "embed"
	"fmt"
	"slices"
)

// dockerKey is Docker's apt signing key (fingerprint 9DC8 5822 9FC7 DD38
// 854A E2D8 8D81 803C 0EBF CD88, the one docs.docker.com publishes),
// built into the helper so installing Docker never trusts a key fetched
// at run time. sha256 1500c1f5…b3a570, the same file for Debian and Ubuntu.
//
//go:embed keys/docker.asc
var dockerKey string

// postgresKey is PostgreSQL's apt signing key (fingerprint B97B 0AFC AA1A
// 47F0 44F2 44A0 7FCC 7D46 ACCC 4CF8, the one postgresql.org/download
// publishes), from postgresql.org/media/keys/ACCC4CF8.asc. sha256
// 0144068502a1…4e8e76.
//
//go:embed keys/postgresql.asc
var postgresKey string

// aptRepo is a third-party repository the helper knows how to add.
type aptRepo struct {
	Title string
	// Host is how existing sources for it are recognised.
	Host string
	// Distros it publishes for (os-release ID), with its base URL.
	URLs    map[string]string
	Key     string
	KeyPath string
	// SourcesPath is a deb822 file, the format apt documents since 2.x.
	SourcesPath string
	// SuiteSuffix follows the codename ("-pgdg": bookworm-pgdg), and
	// Component is the one section used, "stable" when empty.
	SuiteSuffix string
	Component   string
}

var aptRepos = map[string]aptRepo{
	"docker": {
		Title: "Docker's",
		Host:  "download.docker.com",
		URLs: map[string]string{
			"debian": "https://download.docker.com/linux/debian",
			"ubuntu": "https://download.docker.com/linux/ubuntu",
		},
		Key:         dockerKey,
		KeyPath:     "/etc/apt/keyrings/docker.asc",
		SourcesPath: "/etc/apt/sources.list.d/docker.sources",
	},
	// PGDG, PostgreSQL's own repository: every supported major version,
	// side by side, for the postgresql recipe's version choice.
	"pgdg": {
		Title: "PostgreSQL's",
		Host:  "apt.postgresql.org",
		URLs: map[string]string{
			"debian": "https://apt.postgresql.org/pub/repos/apt",
			"ubuntu": "https://apt.postgresql.org/pub/repos/apt",
		},
		Key:         postgresKey,
		KeyPath:     "/etc/apt/keyrings/postgresql.asc",
		SourcesPath: "/etc/apt/sources.list.d/pgdg.sources",
		SuiteSuffix: "-pgdg",
		Component:   "main",
	},
}

func (pl *planner) repo(s Step) error {
	repo := aptRepos[s.Repo]
	osr, err := pl.probe.OS(pl.ctx)
	if err != nil {
		return err
	}
	url, ok := repo.URLs[osr.ID]
	if !ok || osr.Codename == "" {
		return &BlockedError{Reason: fmt.Sprintf("%s package repository supports Debian and Ubuntu; this server runs %s.", repo.Title, osr.Pretty)}
	}
	others, err := pl.probe.AptSourcesMentioning(pl.ctx, repo.Host)
	if err != nil {
		return err
	}
	others = slices.DeleteFunc(others, func(f string) bool { return f == repo.SourcesPath })
	if len(others) > 0 {
		// A second entry with another Signed-By makes apt refuse to run.
		pl.unchanged(fmt.Sprintf("%s package repository is already set up in %s", repo.Title, others[0]))
		return nil
	}
	component := repo.Component
	if component == "" {
		component = "stable"
	}
	sources := fmt.Sprintf("Types: deb\nURIs: %s\nSuites: %s%s\nComponents: %s\nSigned-By: %s\n", url, osr.Codename, repo.SuiteSuffix, component, repo.KeyPath)
	for _, f := range []struct {
		step Step
		body string
	}{
		// No marker in the key file: apt reads it as an armored key.
		{Step{Kind: StepFileWrite, Path: repo.KeyPath, Comment: "none", Mode: "0644"}, repo.Key},
		{Step{Kind: StepFileWrite, Path: repo.SourcesPath, Mode: "0644"}, sources},
	} {
		if err := planFileContent(pl, f.step, f.body); err != nil {
			return err
		}
	}
	return nil
}
