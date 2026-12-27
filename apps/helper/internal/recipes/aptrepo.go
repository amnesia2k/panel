package recipes

import (
	_ "embed"
	"fmt"
	"runtime"
	"slices"
	"strings"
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

// mongodbKey is MongoDB's apt signing key for the 9.x series, served at
// https://pgp.mongodb.com/server-9.asc: "MongoDB 9 Release Signing Key
// <packaging@mongodb.com>", fingerprint B3B4 2B6C 39E5 CDDE C0A2 7E3C F366
// D55B 602E 502D, sha256 a8ec953b…bd10162. Checked against the Release
// files of repo.mongodb.org for bookworm, trixie, jammy and noble, which it
// signs. Built in for the same reason as Docker's.
//
//go:embed keys/mongodb-server-9.asc
var mongodbKey string

// hostArch is the CPU the helper was built for, which is the server's:
// releases ship one helper per architecture. A variable for the tests.
var hostArch = runtime.GOARCH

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
	// Suite is the suite with %s for the codename; "" means the codename.
	Suite string
	// Components per distro; none means "stable" (Docker's).
	Components map[string]string
	// Codenames and Arches it publishes packages for, per distro; none
	// means any. A repository without packages for the server makes apt
	// install fail half-way, so the plan refuses first and says why.
	Codenames map[string][]string
	Arches    map[string][]string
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
		Suite:       "%s-pgdg",
		Components:  map[string]string{"debian": "main", "ubuntu": "main"},
	},
	// MongoDB 9.0 (TODO.md Phase 7.2). Checked on repo.mongodb.org in
	// December 2026: mongodb-org-server is published for Ubuntu 22.04 and
	// 24.04 on amd64 and arm64, and for Debian 12 and 13 on amd64 only.
	"mongodb": {
		Title: "MongoDB's",
		Host:  "repo.mongodb.org",
		URLs: map[string]string{
			"debian": "https://repo.mongodb.org/apt/debian",
			"ubuntu": "https://repo.mongodb.org/apt/ubuntu",
		},
		Key:         mongodbKey,
		KeyPath:     "/etc/apt/keyrings/mongodb-server-9.asc",
		SourcesPath: "/etc/apt/sources.list.d/mongodb-org-9.0.sources",
		Suite:       "%s/mongodb-org/9.0",
		Components:  map[string]string{"debian": "main", "ubuntu": "multiverse"},
		Codenames:   map[string][]string{"debian": {"bookworm", "trixie"}, "ubuntu": {"jammy", "noble"}},
		Arches:      map[string][]string{"debian": {"amd64"}, "ubuntu": {"amd64", "arm64"}},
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
	if reason := repo.unsupported(osr, hostArch); reason != "" {
		return &BlockedError{Reason: reason}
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
	sources := fmt.Sprintf("Types: deb\nURIs: %s\nSuites: %s\nComponents: %s\nSigned-By: %s\n", url, repo.suite(osr.Codename), repo.component(osr.ID), repo.KeyPath)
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

func (r aptRepo) suite(codename string) string {
	if r.Suite == "" {
		return codename
	}
	return fmt.Sprintf(r.Suite, codename)
}

func (r aptRepo) component(distro string) string {
	if c, ok := r.Components[distro]; ok {
		return c
	}
	return "stable"
}

// unsupported explains why the repository has nothing for this server, or
// returns "" when it has.
func (r aptRepo) unsupported(osr OSRelease, arch string) string {
	if names, ok := r.Codenames[osr.ID]; ok && !slices.Contains(names, osr.Codename) {
		return fmt.Sprintf("%s package repository has no packages for %s; it publishes for %s %s only.",
			r.Title, osr.Pretty, titleCase(osr.ID), strings.Join(names, ", "))
	}
	if arches, ok := r.Arches[osr.ID]; ok && !slices.Contains(arches, arch) {
		return fmt.Sprintf("%s package repository has no %s packages for %s on this server's processor (%s); it publishes %s only.",
			r.Title, titleCase(osr.ID), osr.Pretty, arch, strings.Join(arches, ", "))
	}
	return ""
}

func titleCase(s string) string {
	if s == "" {
		return s
	}
	return strings.ToUpper(s[:1]) + s[1:]
}
