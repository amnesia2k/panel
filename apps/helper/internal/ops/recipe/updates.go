package recipe

import (
	"context"
	"time"

	"panel/helper/internal/protocol"
	"panel/helper/internal/recipes"
	"panel/helper/internal/rpc"
)

// Updates answers system.updates: what `apt-get upgrade` would upgrade, from
// the package lists already on the server. It reuses the simulation the
// setup catalog caches, so the top bar asking every few minutes costs
// nothing while apt's state is unchanged.
func (s *Service) Updates(ctx context.Context, _ rpc.Caller, _ rpc.NoParams) (protocol.SystemUpdatesResult, error) {
	u, err := s.Probe.PendingUpgrades(ctx)
	if err != nil {
		return protocol.SystemUpdatesResult{Packages: []string{}, Security: []string{}}, probeError(err)
	}
	out := protocol.SystemUpdatesResult{Packages: u.Packages, Security: u.Security}
	if out.Packages == nil {
		out.Packages = []string{}
	}
	if out.Security == nil {
		out.Security = []string{}
	}
	if u.ListsAge != recipes.NoLists {
		age := int(u.ListsAge.Seconds())
		out.ListsAgeSeconds = &age
	}
	return out, nil
}

const (
	// listsStaleAfter is when the panel refreshes the package lists itself.
	// apt-daily.timer refreshes them about twice a day on Debian and
	// Ubuntu, and unattended-upgrades does too: lists older than a day mean
	// nothing on this server keeps them fresh, and the update count would
	// otherwise stay at whatever it was weeks ago.
	listsStaleAfter = 24 * time.Hour
	// listsRefreshEvery is the most often the panel runs apt-get update,
	// so a mirror that keeps failing isn't asked every hour.
	listsRefreshEvery = 6 * time.Hour
	// listsCheckEvery is how often the age is looked at.
	listsCheckEvery = time.Hour
	// listsFirstCheck leaves the boot's own apt-daily run and the helper's
	// start-up alone before the first look.
	listsFirstCheck = 5 * time.Minute
)

// KeepListsFresh refreshes stale package lists in the background until ctx
// ends. refresh runs apt-get update; after a refresh, done is called (main
// warms the upgrade simulation again).
func (s *Service) KeepListsFresh(ctx context.Context, refresh func(context.Context) error, done func(), logf func(string, ...any)) {
	var last time.Time
	wait := listsFirstCheck
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
		wait = listsCheckEvery
		if !s.listsNeedRefresh(ctx, last, time.Now()) {
			continue
		}
		last = time.Now()
		if err := refresh(ctx); err != nil {
			// apt busy (the daily upgrade, a person's apt) or a mirror down:
			// the count stays as it was and the next try is later.
			logf("package lists refresh failed", "error", err.Error())
			continue
		}
		done()
	}
}

// listsNeedRefresh says whether to run apt-get update now: the lists are
// stale, the panel hasn't tried in listsRefreshEvery, and no job runs (a
// job may be running apt itself).
func (s *Service) listsNeedRefresh(ctx context.Context, last, now time.Time) bool {
	if !last.IsZero() && now.Sub(last) < listsRefreshEvery {
		return false
	}
	if s.Jobs != nil && s.Jobs.Busy() {
		return false
	}
	_, age, err := s.Probe.Upgradable(ctx)
	return err == nil && age > listsStaleAfter
}
