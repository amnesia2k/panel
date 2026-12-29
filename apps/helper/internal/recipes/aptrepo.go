package recipes

import (
	_ "embed"
	"fmt"
	"runtime"
	"slices"
	"strings"
	"time"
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

// The vendors' keys for the Phase 7.5 engines, each downloaded from the URL
// the vendor's install guide gives, checked against the InRelease file of
// its repository (gpg --verify, December 2026) and built in for the same
// reason as Docker's. Fingerprints are the primary keys'; sha256 is of the
// file as served.
var (
	// clickhouseKey: https://packages.clickhouse.com/rpm/lts/repodata/repomd.xml.key,
	// "ClickHouse Inc. Repositories Key <packages@clickhouse.com>",
	// fingerprint 3A9E A119 3A97 B548 BE14 57D4 8919 F6BD 2B48 D754 (its
	// signing subkey 885E 2BDC F96B 0B45 ABF0 5845 3E4A D471 9DDE 9A38
	// signs packages.clickhouse.com/deb), sha256 74c1dfd8…8d42ad0.
	//
	//go:embed keys/clickhouse.asc
	clickhouseKey string
	// elasticKey: https://artifacts.elastic.co/GPG-KEY-elasticsearch,
	// "Elasticsearch (Elasticsearch Signing Key) <dev_ops@elasticsearch.org>",
	// fingerprint 4609 5ACC 8548 582C 1A26 99A9 D27D 666C D88E 42B4,
	// sha256 db52809c…db90f5eb.
	//
	//go:embed keys/elasticsearch.asc
	elasticKey string
	// opensearchKey: https://artifacts.opensearch.org/publickeys/opensearch-release.pgp,
	// the key for OpenSearch 3.x, "OpenSearch Project <release@opensearch.org>",
	// fingerprint A8B2 D9E0 4CD5 1FEF 6AA2 DB53 BA81 D999 8119 1457 (signing
	// subkey 530B 46D4 B4C3 E62A 4CD6 E7A0 4E92 75EE 6BA2 427F, valid to
	// March 2027: OpenSearch extends it in the same file), sha256
	// 6571e52a…5bfbead29.
	//
	//go:embed keys/opensearch-release.asc
	opensearchKey string
	// couchdbKey: https://couchdb.apache.org/repo/keys.asc, "The Apache
	// Software Foundation (Package repository signing key) <root@apache.org>",
	// fingerprint 390E F70B B1EA 12B2 7739 6295 0EE6 2FB3 7A00 258D,
	// sha256 a5a60668…faceadb881.
	//
	//go:embed keys/couchdb.asc
	couchdbKey string
	// influxdataKey: https://repos.influxdata.com/influxdata-archive.key,
	// "InfluxData Package Signing Key <support@influxdata.com>", fingerprint
	// 24C9 75CB A61A 024E E1B6 3178 7C3D 5715 9FC2 F927 (signing subkey AC10
	// D744 9F34 3ADC EFDD C2B6 DA61 C26A 0585 BD3B, valid to January 2029;
	// the older influxdata-archive_compat.key expired in January 2026),
	// sha256 40557e26…0b904d5dac.
	//
	//go:embed keys/influxdata-archive.asc
	influxdataKey string
	// neo4jKey: https://debian.neo4j.com/neotechnology.gpg.key, "Neo4j
	// Admins <admins@neotechnology.com>", fingerprint 1EEF B876 7D49 24B8
	// 6EAD 08A4 59D7 00E4 D37F 5F19, sha256 e9579deb…409f52513. It expires
	// on 31 December 2026 (neo4jKeyExpires): Neo4j has extended it before,
	// in the same file, which then needs fetching and checking again.
	//
	//go:embed keys/neo4j.asc
	neo4jKey string
)

// neo4jKeyExpires is when the built-in Neo4j key stops being valid. After
// it, apt refuses Neo4j's repository (EXPKEYSIG), so the plan refuses
// first and says why.
var neo4jKeyExpires = time.Date(2027, time.January, 1, 0, 0, 0, 0, time.UTC)

// now is the clock the key expiry is checked against; a variable for the
// tests.
var now = time.Now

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
	// Refused are releases the repository publishes for whose packages
	// can't install there, by "distro/codename", with the reason (Neo4j
	// needs a Java the release doesn't package).
	Refused map[string]string
	// KeyExpires is when the built-in key expires; zero for keys without
	// an expiry.
	KeyExpires time.Time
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
	// The Phase 7.5 engines (TODO.md 7.5). What each publishes was read
	// from its InRelease and Packages files in December 2026; the helper
	// is built for amd64 and arm64 only, so only those are listed.
	//
	// ClickHouse: one "stable" suite for every Debian and Ubuntu release,
	// amd64 and arm64 (26.12 at the time).
	"clickhouse": {
		Title: "ClickHouse's",
		Host:  "packages.clickhouse.com",
		URLs: map[string]string{
			"debian": "https://packages.clickhouse.com/deb",
			"ubuntu": "https://packages.clickhouse.com/deb",
		},
		Key:         clickhouseKey,
		KeyPath:     "/etc/apt/keyrings/clickhouse.asc",
		SourcesPath: "/etc/apt/sources.list.d/clickhouse.sources",
		Suite:       "stable",
		Components:  bothDistros("main"),
		Arches:      bothDistros([]string{"amd64", "arm64"}),
	},
	// Elasticsearch 9.x (9.6 at the time): one suite, amd64 and arm64,
	// with its own Java inside the package.
	"elasticsearch": {
		Title: "Elastic's",
		Host:  "artifacts.elastic.co",
		URLs: map[string]string{
			"debian": "https://artifacts.elastic.co/packages/9.x/apt",
			"ubuntu": "https://artifacts.elastic.co/packages/9.x/apt",
		},
		Key:         elasticKey,
		KeyPath:     "/etc/apt/keyrings/elasticsearch.asc",
		SourcesPath: "/etc/apt/sources.list.d/elastic-9.x.sources",
		Suite:       "stable",
		Components:  bothDistros("main"),
		Arches:      bothDistros([]string{"amd64", "arm64"}),
	},
	// OpenSearch 3.x (3.10 at the time): one suite, amd64 and arm64, Java
	// inside the package.
	"opensearch": {
		Title: "OpenSearch's",
		Host:  "artifacts.opensearch.org",
		URLs: map[string]string{
			"debian": "https://artifacts.opensearch.org/releases/bundle/opensearch/3.x/apt",
			"ubuntu": "https://artifacts.opensearch.org/releases/bundle/opensearch/3.x/apt",
		},
		Key:         opensearchKey,
		KeyPath:     "/etc/apt/keyrings/opensearch-release.asc",
		SourcesPath: "/etc/apt/sources.list.d/opensearch-3.x.sources",
		Suite:       "stable",
		Components:  bothDistros("main"),
		Arches:      bothDistros([]string{"amd64", "arm64"}),
	},
	// CouchDB 3.5, from Apache's repository on JFrog: a suite per release,
	// couchdb built for Debian 12 and 13 and Ubuntu 22.04 and 24.04, amd64
	// and arm64 on each.
	"couchdb": {
		Title: "Apache CouchDB's",
		Host:  "apache.jfrog.io",
		URLs: map[string]string{
			"debian": "https://apache.jfrog.io/artifactory/couchdb-deb",
			"ubuntu": "https://apache.jfrog.io/artifactory/couchdb-deb",
		},
		Key:         couchdbKey,
		KeyPath:     "/etc/apt/keyrings/couchdb.asc",
		SourcesPath: "/etc/apt/sources.list.d/couchdb.sources",
		Components:  bothDistros("main"),
		Codenames:   map[string][]string{"debian": {"bookworm", "trixie"}, "ubuntu": {"jammy", "noble"}},
		Arches:      bothDistros([]string{"amd64", "arm64"}),
	},
	// InfluxData's repository: one "stable" suite under /debian for Debian
	// and Ubuntu alike, influxdb2 (2.10 at the time) for amd64 and arm64.
	"influxdata": {
		Title: "InfluxData's",
		Host:  "repos.influxdata.com",
		URLs: map[string]string{
			"debian": "https://repos.influxdata.com/debian",
			"ubuntu": "https://repos.influxdata.com/debian",
		},
		Key:         influxdataKey,
		KeyPath:     "/etc/apt/keyrings/influxdata-archive.asc",
		SourcesPath: "/etc/apt/sources.list.d/influxdata.sources",
		Suite:       "stable",
		Components:  bothDistros("main"),
		Arches:      bothDistros([]string{"amd64", "arm64"}),
	},
	// Neo4j's "latest" component: the calendar releases (2026.11 at the
	// time), architecture "all". They need Java 21 or 25, which Debian 12
	// doesn't package (it has 17); Debian 13 and Ubuntu 22.04 (updates)
	// and 24.04 have OpenJDK 21.
	"neo4j": {
		Title: "Neo4j's",
		Host:  "debian.neo4j.com",
		URLs: map[string]string{
			"debian": "https://debian.neo4j.com",
			"ubuntu": "https://debian.neo4j.com",
		},
		Key:         neo4jKey,
		KeyPath:     "/etc/apt/keyrings/neo4j.asc",
		SourcesPath: "/etc/apt/sources.list.d/neo4j.sources",
		Suite:       "stable",
		Components:  bothDistros("latest"),
		Arches:      bothDistros([]string{"amd64", "arm64"}),
		Refused: map[string]string{
			"debian/bookworm": "Neo4j's current packages need Java 21, and Debian 12 only packages Java 17. " +
				"Run Neo4j in a container instead (Database in a container, neo4j:5), or use Debian 13 or Ubuntu.",
		},
		KeyExpires: neo4jKeyExpires,
	},
}

// bothDistros is the same value for Debian and Ubuntu.
func bothDistros[T any](v T) map[string]T { return map[string]T{"debian": v, "ubuntu": v} }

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
	// A fixed suite ("stable") is the same for every release.
	if !strings.Contains(r.Suite, "%s") {
		return r.Suite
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
	if !r.KeyExpires.IsZero() && !now().Before(r.KeyExpires) {
		return fmt.Sprintf("%s signing key built into this panel expired on %s, so apt would refuse the repository. "+
			"Update the panel to get the renewed key, or use Database in a container meanwhile.",
			r.Title, r.KeyExpires.AddDate(0, 0, -1).Format("2 January 2006"))
	}
	if reason, ok := r.Refused[osr.ID+"/"+osr.Codename]; ok {
		return reason
	}
	if names, ok := r.Codenames[osr.ID]; ok && !slices.Contains(names, osr.Codename) {
		return fmt.Sprintf("%s package repository has no packages for %s; it publishes for %s %s only. %s",
			r.Title, osr.Pretty, titleCase(osr.ID), strings.Join(names, ", "), containerRoute)
	}
	if arches, ok := r.Arches[osr.ID]; ok && !slices.Contains(arches, arch) {
		return fmt.Sprintf("%s package repository has no %s packages for %s on this server's processor (%s); it publishes %s only. %s",
			r.Title, titleCase(osr.ID), osr.Pretty, arch, strings.Join(arches, ", "), containerRoute)
	}
	return ""
}

// containerRoute ends a refusal: the official image may still run here.
const containerRoute = "Database in a container can run it from its official image instead, where one is published for this processor."

func titleCase(s string) string {
	if s == "" {
		return s
	}
	return strings.ToUpper(s[:1]) + s[1:]
}
