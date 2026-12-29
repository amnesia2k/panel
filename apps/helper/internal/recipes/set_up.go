package recipes

import (
	"context"
	"path"
	"regexp"
	"strings"
)

// AlreadySetUp says how the recipe's software is already on the server, or
// "" when it isn't (or the recipe has no set_up_when). Packages come first
// because "package docker.io" tells the user more than a unit name does.
func AlreadySetUp(ctx context.Context, r *Recipe, probe Prober) (string, error) {
	if r.SetUpWhen == nil {
		return "", nil
	}
	found, err := setUpBy(ctx, r.SetUpWhen, probe)
	if err != nil || found == "" {
		return "", err
	}
	msg := "Already set up on this server (" + found + "). The panel leaves it as it is."
	missing, err := missingExtras(ctx, r.SetUpWhen.Extras, probe)
	if err != nil {
		return "", err
	}
	if len(missing) > 0 {
		msg += " Not installed yet: " + strings.Join(missing, ", ") + "; apply this to add them."
	}
	if r.SetUpWhen.Note != "" {
		msg += " " + strings.TrimSpace(r.SetUpWhen.Note)
	}
	return msg, nil
}

// setUpBy names the first package, unit or file of w found here.
func setUpBy(ctx context.Context, w *SetUpWhen, probe Prober) (string, error) {
	if len(w.Packages) > 0 {
		installed, err := probe.InstalledPackages(ctx)
		if err != nil {
			return "", err
		}
		for _, name := range w.Packages {
			if installed[name] {
				return "package " + name, nil
			}
		}
	}
	for _, unit := range w.Units {
		exists, err := probe.UnitExists(ctx, unit)
		if err != nil {
			return "", err
		}
		if exists {
			return unit, nil
		}
	}
	for _, file := range w.Files {
		content, _, exists, err := probe.ReadFile(ctx, file)
		if err != nil {
			// Something that isn't a plain file (a link, a huge file) is
			// still the software being there.
			return path.Dir(file), nil
		}
		if exists {
			return describeFile(file, content), nil
		}
	}
	return "", nil
}

// versionLine is what a VERSION file starts with: "go1.27.5".
var versionLine = regexp.MustCompile(`^[a-z]*[0-9]+(\.[0-9]+){0,3}$`)

// describeFile says what a found file stands for: Go's VERSION file names
// the release ("go1.25.3 in /usr/local/go"), a package.json its folder.
func describeFile(file string, content []byte) string {
	dir := path.Dir(file)
	if path.Base(file) == "VERSION" {
		first, _, _ := strings.Cut(strings.TrimSpace(string(content)), "\n")
		if versionLine.MatchString(first) {
			return first + " in " + dir
		}
	}
	if path.Base(file) == "package.json" {
		return dir
	}
	return file
}

func missingExtras(ctx context.Context, extras []string, probe Prober) ([]string, error) {
	if len(extras) == 0 {
		return nil, nil
	}
	installed, err := probe.InstalledPackages(ctx)
	if err != nil {
		return nil, err
	}
	var missing []string
	for _, name := range extras {
		if !installed[name] {
			missing = append(missing, name)
		}
	}
	return missing, nil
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
