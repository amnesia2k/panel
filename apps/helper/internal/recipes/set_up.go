package recipes

import (
	"context"
	"fmt"
)

// AlreadySetUp says how the recipe's software is already on the server, or
// "" when it isn't (or the recipe has no set_up_when). Packages come first
// because "package docker.io" tells the user more than a unit name does.
func AlreadySetUp(ctx context.Context, r *Recipe, probe Prober) (string, error) {
	if r.SetUpWhen == nil {
		return "", nil
	}
	if len(r.SetUpWhen.Packages) > 0 {
		installed, err := probe.InstalledPackages(ctx)
		if err != nil {
			return "", err
		}
		for _, name := range r.SetUpWhen.Packages {
			if installed[name] {
				return fmt.Sprintf("Already set up on this server (package %s). The panel leaves it as it is.", name), nil
			}
		}
	}
	for _, unit := range r.SetUpWhen.Units {
		exists, err := probe.UnitExists(ctx, unit)
		if err != nil {
			return "", err
		}
		if exists {
			return fmt.Sprintf("Already set up on this server (%s). The panel leaves it as it is.", unit), nil
		}
	}
	return "", nil
}

// Listed says whether the recipe belongs in the catalog on this server: it
// always does, unless it has listed_when and none of those packages is
// installed.
func Listed(ctx context.Context, r *Recipe, probe Prober) (bool, error) {
	if len(r.ListedWhen) == 0 {
		return true, nil
	}
	installed, err := probe.InstalledPackages(ctx)
	if err != nil {
		return false, err
	}
	for _, name := range r.ListedWhen {
		if installed[name] {
			return true, nil
		}
	}
	return false, nil
}
