package recipes

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
)

// PerPerson marks a recipe set up for one account at a time (Node.js
// through nvm, PM2, the docker group). Its form names the account, so with
// no default there was nothing to plan against and the catalog showed
// "Needs your input" even when the person's account already had it all.
// The catalog now checks each person's account with Check instead.
type PerPerson struct {
	// Input is the username input that names the account.
	Input string `yaml:"input"`
	// Check is one of perPersonChecks.
	Check string `yaml:"check"`
}

// perPersonChecks say whether an account already has the software, and
// what was found, in a few words for the catalog.
var perPersonChecks = map[string]func(ctx context.Context, probe Prober, user UserInfo) (string, error){
	"node":         nodeFor,
	"pm2":          pm2For,
	"docker-group": dockerGroupFor,
}

// shownVersion keeps what is read from a person's files plain before it is
// shown: the files belong to the account, not to the panel.
var shownVersion = regexp.MustCompile(`^v?[0-9]+(\.[0-9]+){0,3}$`)

// nodeFor finds Node.js installed through nvm, however nvm got there.
func nodeFor(ctx context.Context, probe Prober, user UserInfo) (string, error) {
	newest, err := newestNvmNode(ctx, probe, user.Home)
	if err != nil || newest == "" {
		return "", err
	}
	return "Node.js " + strings.TrimPrefix(newest, "v") + " through nvm", nil
}

// pm2For finds PM2 under any of the account's nvm Node.js versions.
func pm2For(ctx context.Context, probe Prober, user UserInfo) (string, error) {
	dir := strings.TrimRight(user.Home, "/") + "/.nvm/versions/node"
	versions, err := probe.ListDir(ctx, dir)
	if err != nil {
		return "", err
	}
	for _, v := range versions {
		if !nodeDirPattern.MatchString(v) {
			continue
		}
		pkg, _, exists, err := probe.ReadFile(ctx, dir+"/"+v+"/lib/node_modules/pm2/package.json")
		if err != nil || !exists {
			// A file that isn't a plain file (a link) is someone else's
			// business, not a reason to fail the whole catalog.
			continue
		}
		var meta struct{ Version string }
		if json.Unmarshal(pkg, &meta) == nil && shownVersion.MatchString(meta.Version) {
			return "PM2 " + meta.Version, nil
		}
		return "PM2", nil
	}
	return "", nil
}

// dockerGroupFor is membership of the docker group, which is what "docker
// without sudo" means.
func dockerGroupFor(_ context.Context, _ Prober, user UserInfo) (string, error) {
	if slices.Contains(user.Groups, "docker") {
		return "in the docker group", nil
	}
	return "", nil
}

// newestNvmNode is the highest vX.Y.Z folder in ~/.nvm/versions/node.
func newestNvmNode(ctx context.Context, probe Prober, home string) (string, error) {
	versions, err := probe.ListDir(ctx, strings.TrimRight(home, "/")+"/.nvm/versions/node")
	if err != nil {
		return "", err
	}
	best := ""
	for _, v := range versions {
		if nodeDirPattern.MatchString(v) && newerNode(v, best) {
			best = v
		}
	}
	return best, nil
}

// DoneFor checks every person's account against a per-person recipe and
// returns the accounts that already have it, with a note naming what was
// found on each ("Done for ola (Node.js 24.11.0 through nvm)."). Nothing
// for a recipe without per_person.
func DoneFor(ctx context.Context, r *Recipe, probe Prober) ([]string, string, error) {
	if r.PerPerson == nil {
		return nil, "", nil
	}
	check := perPersonChecks[r.PerPerson.Check]
	people, err := probe.People(ctx)
	if err != nil {
		return nil, "", err
	}
	var names, found []string
	for _, person := range people {
		info, err := probe.User(ctx, person.Name)
		if err != nil {
			return nil, "", err
		}
		if !info.Exists || info.System {
			continue
		}
		what, err := check(ctx, probe, info)
		if err != nil {
			return nil, "", err
		}
		if what != "" {
			names = append(names, person.Name)
			found = append(found, fmt.Sprintf("%s (%s)", person.Name, what))
		}
	}
	if len(names) == 0 {
		return nil, "", nil
	}
	return names, "Done for " + strings.Join(found, ", ") + ".", nil
}

func (pp *PerPerson) validate(inputs map[string]*Input) error {
	if _, ok := perPersonChecks[pp.Check]; !ok {
		return fmt.Errorf("per_person: check %q isn't one the helper knows", pp.Check)
	}
	in, ok := inputs[pp.Input]
	if !ok || in.Type != InputUsername {
		return fmt.Errorf("per_person: input %q must name a username input", pp.Input)
	}
	return nil
}
