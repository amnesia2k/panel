package apps

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"panel/helper/internal/recipes"
	"panel/helper/internal/rpc"
)

// listMachine has app records in /var/lib/panel/apps.
type listMachine struct{ machine }

func (m *listMachine) ListDir(_ context.Context, p string) ([]string, error) {
	var names []string
	for f := range m.files {
		if name, ok := strings.CutPrefix(f, recipes.AppsRecord); ok && p == strings.TrimSuffix(recipes.AppsRecord, "/") {
			names = append(names, name)
		}
	}
	return names, nil
}

// The statuses are read side by side; the list must still come back whole,
// sorted by name, skipping files that aren't app records.
func TestListReturnsEveryAppInOrder(t *testing.T) {
	m := &listMachine{machine{files: map[string]string{recipes.AppsRecord + "notes.txt": "x"}}}
	for _, name := range []string{"web", "api", "shop", "blog", "admin", "docs", "mail", "cron", "jobs", "ws"} {
		rec, _ := json.Marshal(recipes.AppRecord{Settings: recipes.AppSettings{Name: name, User: "alice", Runtime: recipes.RuntimePM2, Port: 3000}})
		m.files[recipes.AppRecordPath(name)] = string(rec)
	}
	res, err := (&Service{Probe: m}).List(context.Background(), rpc.Caller{}, rpc.NoParams{})
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, a := range res.Apps {
		got = append(got, a.Settings.Name)
	}
	if strings.Join(got, " ") != "admin api blog cron docs jobs mail shop web ws" {
		t.Fatalf("got %v", got)
	}
}
