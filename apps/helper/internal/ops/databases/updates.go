package databases

import (
	"context"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode"

	"panel/helper/internal/execx"
	"panel/helper/internal/ops/tools"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// The Overview tab's "a newer version is available", for engines a panel
// recipe installed (PLAN.md 5.9.7). The cheap source is apt itself:
// `apt-cache policy` reads the package lists already on disk (no network,
// no root needed, well under a second) and names the version apt would
// install. Containers from the database-container recipe aren't covered:
// their images are pinned by digest, so a newer tag is a recipe change,
// not something this server can be asked about.

const (
	aptCacheBin = "/usr/bin/apt-cache"
	// aptPolicyTimeout bounds apt-cache: it only reads local files.
	aptPolicyTimeout = 15 * time.Second
)

// pgServerPackage is PostgreSQL's server package on Debian and Ubuntu,
// one per major (postgresql-16), which is what keeps majors apart.
var pgServerPackage = regexp.MustCompile(`^postgresql-[0-9]+$`)

// serverPackages are the installed packages that carry an engine's server:
// the first of enginePackages' prefixes that matches anything, like
// packageVersion.
func serverPackages(eng protocol.DatabaseEngine, pkgs map[string]string) []string {
	var out []string
	if eng == protocol.DatabaseEnginePostgresql {
		for n := range pkgs {
			if pgServerPackage.MatchString(n) {
				out = append(out, n)
			}
		}
		sort.Strings(out)
		return out
	}
	for _, prefix := range enginePackages[eng] {
		for n := range pkgs {
			if n == prefix || strings.HasPrefix(n, prefix+"-") {
				out = append(out, n)
			}
		}
		if len(out) > 0 {
			break
		}
	}
	sort.Strings(out)
	return out
}

// SystemAptPolicy runs `apt-cache policy` for the packages.
func SystemAptPolicy(ctx context.Context, names []string) ([]byte, error) {
	res, err := execx.Run(ctx, execx.Cmd{Path: aptCacheBin, Args: append([]string{"policy", "--"}, names...), Dir: "/", Timeout: aptPolicyTimeout})
	if err != nil {
		return nil, err
	}
	return res.Stdout, nil
}

// Updates lists newer packages for the engines a panel recipe installed.
// Best effort: no journal, no apt or an unreadable answer is "nothing
// newer", never a failed Overview.
func (s *Service) Updates(ctx context.Context, _ rpc.Caller, _ rpc.NoParams) (protocol.DatabasesUpdatesResult, error) {
	out := protocol.DatabasesUpdatesResult{Updates: []protocol.DatabaseEngineUpdate{}}
	if s.PanelInstalled == nil {
		return out, nil
	}
	pkgs := s.packages()
	owner := map[string]protocol.DatabaseEngine{}
	var names []string
	for eng, yes := range s.PanelInstalled() {
		if !yes {
			continue
		}
		for _, n := range serverPackages(eng, pkgs) {
			owner[n] = eng
			names = append(names, n)
		}
	}
	if len(names) == 0 {
		return out, nil
	}
	sort.Strings(names)
	policy := s.AptPolicy
	if policy == nil {
		policy = SystemAptPolicy
	}
	raw, err := policy(ctx, names)
	if err != nil {
		return out, nil
	}
	candidates := tools.ParseCandidates(raw)
	for _, n := range names {
		installed, candidate := pkgs[n], candidates[n]
		if candidate == "" || CompareDebianVersions(candidate, installed) <= 0 {
			continue
		}
		out.Updates = append(out.Updates, protocol.DatabaseEngineUpdate{
			Engine: owner[n], Package: n, Installed: installed, Candidate: candidate,
			SameMajor: majorOf(candidate) == majorOf(installed),
		})
	}
	return out, nil
}

// majorOf is the first number of the engine's own version: 16 for
// "16.4-1.pgdg24.04+1", 7 for "5:7.0.15-1~deb12u1".
func majorOf(v string) string {
	up := UpstreamVersion(v)
	major, _, _ := strings.Cut(up, ".")
	return major
}

// CompareDebianVersions orders two Debian package versions the way dpkg
// does ([epoch:]upstream[-revision]): -1, 0 or 1. Written here rather
// than calling `dpkg --compare-versions` once per package.
func CompareDebianVersions(a, b string) int {
	ae, au, ar := splitDebian(a)
	be, bu, br := splitDebian(b)
	if c := compareNumbers(ae, be); c != 0 {
		return c
	}
	if c := compareFragment(au, bu); c != 0 {
		return c
	}
	return compareFragment(ar, br)
}

func splitDebian(v string) (epoch, upstream, revision string) {
	epoch = "0"
	if e, rest, ok := strings.Cut(v, ":"); ok {
		epoch, v = e, rest
	}
	if i := strings.LastIndex(v, "-"); i >= 0 {
		return epoch, v[:i], v[i+1:]
	}
	return epoch, v, ""
}

func compareNumbers(a, b string) int {
	a, b = strings.TrimLeft(a, "0"), strings.TrimLeft(b, "0")
	if len(a) != len(b) {
		if len(a) < len(b) {
			return -1
		}
		return 1
	}
	return strings.Compare(a, b)
}

// order is dpkg's weight of a character in a non-digit run: ~ sorts
// before everything (even the end), letters before other symbols.
func order(r rune, ok bool) int {
	switch {
	case !ok:
		return 0
	case r == '~':
		return -1
	case unicode.IsLetter(r):
		return int(r)
	default:
		return int(r) + 256
	}
}

// compareFragment is dpkg's verrevcmp: alternate runs of non-digits
// (compared by order) and digits (compared as numbers).
func compareFragment(a, b string) int {
	ar, br := []rune(a), []rune(b)
	i, j := 0, 0
	for i < len(ar) || j < len(br) {
		for (i < len(ar) && !unicode.IsDigit(ar[i])) || (j < len(br) && !unicode.IsDigit(br[j])) {
			var ac, bc int
			if i < len(ar) && !unicode.IsDigit(ar[i]) {
				ac = order(ar[i], true)
			} else {
				ac = order(0, false)
			}
			if j < len(br) && !unicode.IsDigit(br[j]) {
				bc = order(br[j], true)
			} else {
				bc = order(0, false)
			}
			if ac != bc {
				if ac < bc {
					return -1
				}
				return 1
			}
			if i < len(ar) && !unicode.IsDigit(ar[i]) {
				i++
			}
			if j < len(br) && !unicode.IsDigit(br[j]) {
				j++
			}
		}
		si := i
		for i < len(ar) && unicode.IsDigit(ar[i]) {
			i++
		}
		sj := j
		for j < len(br) && unicode.IsDigit(br[j]) {
			j++
		}
		if c := compareNumbers(string(ar[si:i]), string(br[sj:j])); c != 0 {
			return c
		}
	}
	return 0
}
