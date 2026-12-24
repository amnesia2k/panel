package apps

import (
	"context"

	"panel/helper/internal/protocol"
	"panel/helper/internal/recipes"
	"panel/helper/internal/rpc"
)

// Others lists apps on this server that the panel didn't deploy, read-only,
// so someone with apps already running sees them on the Apps page.
func (s *Service) Others(ctx context.Context, _ rpc.Caller, _ rpc.NoParams) (protocol.AppsOthersResult, error) {
	out := protocol.AppsOthersResult{Apps: []protocol.OtherApp{}}
	managed, err := recipes.ManagedApps(ctx, s.Probe)
	if err != nil {
		return out, internal("Couldn't list the panel's apps", err)
	}
	apps, err := recipes.FindOtherApps(ctx, s.Probe, managed)
	if err != nil {
		return out, internal("Couldn't look for other apps", err)
	}
	for _, a := range apps {
		entry := protocol.OtherApp{Dir: a.Dir, Owner: a.Owner, Runs: []protocol.OtherAppRun{},
			Ports: append([]int{}, a.Ports...), Files: append([]string{}, a.Files...)}
		for _, r := range a.Runs {
			entry.Runs = append(entry.Runs, protocol.OtherAppRun{Kind: protocol.OtherAppRunKind(r.Kind), Name: r.Name, User: r.User, Status: r.Status})
		}
		if a.Repo != "" {
			entry.Repo = &a.Repo
		}
		if a.Branch != "" {
			entry.Branch = &a.Branch
		}
		out.Apps = append(out.Apps, entry)
	}
	return out, nil
}
