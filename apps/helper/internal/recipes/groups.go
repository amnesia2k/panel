package recipes

import (
	"context"
	"strings"
)

// existingGroups reads the group names in /etc/group. known is false when
// the file can't be read (a test machine without one), so callers don't
// refuse on a guess.
func existingGroups(ctx context.Context, p Prober) (names map[string]bool, known bool, err error) {
	data, _, exists, err := p.ReadFile(ctx, "/etc/group")
	if err != nil || !exists {
		return nil, false, err
	}
	names = map[string]bool{}
	for _, line := range strings.Split(string(data), "\n") {
		if name, _, ok := strings.Cut(line, ":"); ok && name != "" {
			names[name] = true
		}
	}
	return names, true, nil
}

// groupSetUpBy names the recipe that creates a group the panel adds people
// to, for the message when it isn't there yet.
var groupSetUpBy = map[string]string{"docker": "Docker"}
