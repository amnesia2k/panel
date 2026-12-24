package apps

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"unicode/utf8"

	"panel/helper/internal/jobs"
	"panel/helper/internal/protocol"
	"panel/helper/internal/recipes"
	"panel/helper/internal/rpc"
)

// app is one deployed app: its record and its account's home.
type app struct {
	record recipes.AppRecord
	home   string
}

func (s *Service) app(ctx context.Context, name string) (app, error) {
	if err := checkSlug(name); err != nil {
		return app{}, err
	}
	data, _, exists, err := s.Probe.ReadFile(ctx, recipes.AppRecordPath(name))
	if err != nil {
		return app{}, internal("Couldn't read the app", err)
	}
	if !exists {
		return app{}, rpc.Errorf(protocol.RpcErrorCodeNotFound, "The panel has no app named %s.", name)
	}
	rec, err := recipes.ParseAppRecord(data)
	if err != nil {
		return app{}, internal("The app's record is damaged", err)
	}
	info, err := s.Probe.User(ctx, rec.Settings.User)
	if err != nil {
		return app{}, internal("Couldn't read the app's account", err)
	}
	if !info.Exists {
		return app{}, rpc.Errorf(protocol.RpcErrorCodeConflict, "The account %s that runs %s no longer exists.", rec.Settings.User, name)
	}
	return app{record: rec, home: strings.TrimRight(info.Home, "/")}, nil
}

// List reports every app the panel deployed, with how it is running.
func (s *Service) List(ctx context.Context, _ rpc.Caller, _ rpc.NoParams) (protocol.AppsListResult, error) {
	out := protocol.AppsListResult{Apps: []protocol.AppEntry{}}
	names, err := s.Probe.ListDir(ctx, strings.TrimSuffix(recipes.AppsRecord, "/"))
	if err != nil {
		return out, internal("Couldn't list the apps", err)
	}
	sort.Strings(names)
	var apps []string
	for _, file := range names {
		if name, ok := strings.CutSuffix(file, ".json"); ok && checkSlug(name) == nil {
			apps = append(apps, name)
		}
	}
	// Each status asks PM2 or Docker as the app's account (~0.8 s), so they
	// run side by side: one after another, five apps took four seconds.
	entries := make([]*protocol.AppEntry, len(apps))
	var wg sync.WaitGroup
	slots := make(chan struct{}, listWorkers)
	for i, name := range apps {
		wg.Add(1)
		slots <- struct{}{}
		go func() {
			defer func() { <-slots; wg.Done() }()
			entries[i] = s.entry(ctx, name)
		}()
	}
	wg.Wait()
	for _, e := range entries {
		if e != nil {
			out.Apps = append(out.Apps, *e)
		}
	}
	return out, nil
}

// listWorkers is how many app statuses List reads at once.
const listWorkers = 8

// entry is one app in the list; nil when its record can't be read.
func (s *Service) entry(ctx context.Context, name string) *protocol.AppEntry {
	a, err := s.app(ctx, name)
	if err != nil {
		return nil
	}
	entry := protocol.AppEntry{Settings: toSettings(a.record.Settings), Commit: a.record.Commit, Webhook: s.hookExists(name)}
	st, err := recipes.ReadAppStatus(ctx, s.Probe, a.record.Settings, a.home)
	entry.Status = toStatus(st)
	if err != nil {
		msg := err.Error()
		entry.Status.Error = &msg
	}
	return &entry
}

func toSettings(s recipes.AppSettings) protocol.AppSettings {
	return protocol.AppSettings{
		Name: s.Name, User: s.User, Repo: s.Repo, Branch: s.Branch, Runtime: protocol.AppSettingsRuntime(s.Runtime),
		NodeVersion: s.NodeVersion, Install: opt(s.Install), Build: opt(s.Build), Migrate: opt(s.Migrate),
		Start: opt(s.Start), Port: s.Port, LoadEnv: s.LoadEnv,
	}
}

func toStatus(st recipes.AppStatus) protocol.AppStatus {
	out := protocol.AppStatus{Running: st.Running, Processes: []protocol.AppProcess{}, Exposed: append([]string{}, st.Exposed...)}
	for _, p := range st.Processes {
		proc := protocol.AppProcess{Name: p.Name, Status: p.Status, Since: p.Since}
		if p.CPU != 0 {
			cpu := p.CPU
			proc.Cpu = &cpu
		}
		if p.Memory != 0 {
			mem := int(p.Memory)
			proc.Memory = &mem
		}
		if p.Restarts != 0 {
			r := p.Restarts
			proc.Restarts = &r
		}
		out.Processes = append(out.Processes, proc)
	}
	return out
}

// maxLogBytes keeps a log answer to something a browser shows quickly.
const maxLogBytes = 1 << 20

// Logs returns the app's newest log lines.
func (s *Service) Logs(ctx context.Context, _ rpc.Caller, p protocol.AppsLogsParams) (protocol.AppsLogsResult, error) {
	a, err := s.app(ctx, p.Name)
	if err != nil {
		return protocol.AppsLogsResult{}, err
	}
	raw, err := s.Probe.RunAsUser(ctx, a.record.Settings.User, nil, recipes.AppLogsArgv(a.record.Settings, a.home, p.Lines), nil)
	var cmdErr *recipes.CommandError
	if err != nil && !errors.As(err, &cmdErr) {
		return protocol.AppsLogsResult{}, internal("Couldn't read the logs", err)
	}
	text := string(raw)
	if err != nil && strings.TrimSpace(text) == "" {
		text = "No logs yet. " + cmdErr.Output
	}
	if len(text) > maxLogBytes {
		text = text[len(text)-maxLogBytes:]
	}
	return protocol.AppsLogsResult{Text: strings.ToValidUTF8(text, "?")}, nil
}

// Control starts, stops or restarts the app, and reports how it runs now.
func (s *Service) Control(ctx context.Context, _ rpc.Caller, p protocol.AppsControlParams) (protocol.AppsControlResult, error) {
	a, err := s.app(ctx, p.Name)
	if err != nil {
		return protocol.AppsControlResult{}, err
	}
	applier := &recipes.Applier{Exec: s.NewExecutor("app-" + p.Name), Probe: s.Probe}
	var out strings.Builder
	ac := recipes.AppChange{Settings: a.record.Settings, Home: a.home, Commit: a.record.Commit}
	if err := applier.ControlApp(ctx, string(p.Action), ac, &out); err != nil {
		return protocol.AppsControlResult{}, rpc.Errorf(protocol.RpcErrorCodeConflict, "Couldn't %s %s: %v", p.Action, p.Name, err)
	}
	st, err := recipes.ReadAppStatus(ctx, s.Probe, a.record.Settings, a.home)
	if err != nil {
		return protocol.AppsControlResult{}, internal("Couldn't read the app's status", err)
	}
	return protocol.AppsControlResult{Status: toStatus(st)}, nil
}

// envScript prints "E" and .env, or "X" and .env.example, or "N".
const envScript = `cd "$1" || exit 3
if [ -f .env ]; then echo E; exec cat .env; fi
if [ -f .env.example ]; then echo X; exec cat .env.example; fi
echo N`

// EnvGet returns the app's .env for editing (or .env.example to start
// from). The account reads it: root never opens a file in a folder the
// account controls.
func (s *Service) EnvGet(ctx context.Context, _ rpc.Caller, p protocol.AppsEnvGetParams) (protocol.AppsEnvGetResult, error) {
	a, err := s.app(ctx, p.Name)
	if err != nil {
		return protocol.AppsEnvGetResult{}, err
	}
	raw, err := s.Probe.RunAsUser(ctx, a.record.Settings.User, nil, []string{bashBin, "-c", envScript, "env", a.record.Settings.Dir()}, nil)
	if err != nil {
		return protocol.AppsEnvGetResult{}, internal("Couldn't read the .env file", err)
	}
	kind, content, _ := strings.Cut(string(raw), "\n")
	out := protocol.AppsEnvGetResult{Content: content}
	switch kind {
	case "E":
		out.Exists = true
	case "X":
		yes := true
		out.FromExample = &yes
	default:
		out.Content = ""
	}
	return out, nil
}

// maxEnvBackups are kept per app, newest first.
const maxEnvBackups = 10

// envWriteScript replaces .env atomically, readable by the account only.
const envWriteScript = `umask 077 && cd "$1" && cat > .env.panel-tmp && mv -f -- .env.panel-tmp .env`

// EnvSet saves the app's .env, keeping the previous one as a root-only
// backup. The content never reaches a log or the journal.
func (s *Service) EnvSet(ctx context.Context, _ rpc.Caller, p protocol.AppsEnvSetParams) (protocol.AppsEnvSetResult, error) {
	if !utf8.ValidString(p.Content) || strings.ContainsRune(p.Content, 0) {
		return protocol.AppsEnvSetResult{}, badRequest("The .env file must be text.")
	}
	a, err := s.app(ctx, p.Name)
	if err != nil {
		return protocol.AppsEnvSetResult{}, err
	}
	current, err := s.EnvGet(ctx, rpc.Caller{}, protocol.AppsEnvGetParams{Name: p.Name})
	if err != nil {
		return protocol.AppsEnvSetResult{}, err
	}
	if current.Exists {
		if err := s.backupEnv(p.Name, current.Content); err != nil {
			return protocol.AppsEnvSetResult{}, internal("Couldn't back up the current .env", err)
		}
	}
	content := p.Content
	if content != "" && !strings.HasSuffix(content, "\n") {
		content += "\n"
	}
	exec := s.NewExecutor("app-env-" + p.Name)
	if err := exec.RunAs(ctx, a.record.Settings.User, []string{bashBin, "-c", envWriteScript, "env", a.record.Settings.Dir()}, []byte(content), io.Discard); err != nil {
		return protocol.AppsEnvSetResult{}, internal("Couldn't save the .env file", err)
	}
	return protocol.AppsEnvSetResult{Saved: true}, nil
}

func (s *Service) backupEnv(name, content string) error {
	dir := filepath.Join(s.StateDir, "env-backups", name)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	file := filepath.Join(dir, s.now().UTC().Format("20060102-150405.000")+".env")
	if err := os.WriteFile(file, []byte(content), 0o600); err != nil {
		return err
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	var names []string
	for _, e := range entries {
		names = append(names, e.Name())
	}
	sort.Strings(names)
	for len(names) > maxEnvBackups {
		_ = os.Remove(filepath.Join(dir, names[0]))
		names = names[1:]
	}
	return nil
}

// hookFile holds an app's webhook secret (root-only).
func (s *Service) hookFile(name string) string {
	return filepath.Join(s.StateDir, "apps", name+".hook")
}

func (s *Service) hookExists(name string) bool {
	_, err := os.Stat(s.hookFile(name))
	return err == nil
}

// hookSecretBytes: 256 bits, like GitHub's own token sizes.
const hookSecretBytes = 32

// Hook shows, creates (or replaces) or deletes the app's webhook secret.
func (s *Service) Hook(ctx context.Context, _ rpc.Caller, p protocol.AppsHookParams) (protocol.AppsHookResult, error) {
	if _, err := s.app(ctx, p.Name); err != nil {
		return protocol.AppsHookResult{}, err
	}
	file := s.hookFile(p.Name)
	switch p.Action {
	case protocol.AppsHookParamsActionDelete:
		if err := os.Remove(file); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return protocol.AppsHookResult{}, internal("Couldn't turn the webhook off", err)
		}
		return protocol.AppsHookResult{}, nil
	case protocol.AppsHookParamsActionCreate:
		b := make([]byte, hookSecretBytes)
		if _, err := rand.Read(b); err != nil {
			return protocol.AppsHookResult{}, internal("Couldn't make a secret", err)
		}
		if err := os.MkdirAll(filepath.Dir(file), 0o700); err != nil {
			return protocol.AppsHookResult{}, internal("Couldn't save the secret", err)
		}
		if err := os.WriteFile(file, []byte(hex.EncodeToString(b)), 0o600); err != nil {
			return protocol.AppsHookResult{}, internal("Couldn't save the secret", err)
		}
	}
	secret, err := os.ReadFile(file) // #nosec G304 -- the name is a checked slug.
	if errors.Is(err, fs.ErrNotExist) {
		return protocol.AppsHookResult{}, nil
	}
	if err != nil {
		return protocol.AppsHookResult{}, internal("Couldn't read the secret", err)
	}
	str := string(secret)
	return protocol.AppsHookResult{Enabled: true, Secret: &str}, nil
}

// Webhook deploys the app when its Git host reports a push to its branch.
// It is public (the host has no panel session): the secret is the check.
// GitHub signs the body (X-Hub-Signature-256); GitLab sends the secret as
// a token (X-Gitlab-Token).
func (s *Service) Webhook(ctx context.Context, _ rpc.Caller, p protocol.AppsWebhookParams) (protocol.AppsWebhookResult, error) {
	refuse := rpc.Errorf(protocol.RpcErrorCodeForbidden, "The webhook's secret doesn't match.")
	if checkSlug(p.Name) != nil {
		return protocol.AppsWebhookResult{}, refuse
	}
	secret, err := os.ReadFile(s.hookFile(p.Name))
	if err != nil {
		// Same answer for "no such app" and "webhook off": nothing to probe.
		return protocol.AppsWebhookResult{}, refuse
	}
	if !validHook(secret, p) {
		return protocol.AppsWebhookResult{}, refuse
	}
	a, err := s.app(ctx, p.Name)
	if err != nil {
		return protocol.AppsWebhookResult{}, err
	}
	var push struct {
		Ref string `json:"ref"`
	}
	_ = json.Unmarshal([]byte(p.Body), &push)
	want := "refs/heads/" + a.record.Settings.Branch
	if push.Ref == "" {
		return protocol.AppsWebhookResult{Message: "Received. It isn't a push, so nothing was deployed."}, nil
	}
	if push.Ref != want {
		return protocol.AppsWebhookResult{Message: "A push to " + push.Ref + "; " + p.Name + " deploys " + want + " only."}, nil
	}
	return s.deploy(ctx, a.record.Settings)
}

func validHook(secret []byte, p protocol.AppsWebhookParams) bool {
	if sig, ok := strings.CutPrefix(deref(p.Signature), "sha256="); ok {
		got, err := hex.DecodeString(sig)
		if err != nil {
			return false
		}
		mac := hmac.New(sha256.New, secret)
		mac.Write([]byte(p.Body))
		return hmac.Equal(got, mac.Sum(nil))
	}
	if token := deref(p.Token); token != "" {
		return subtle.ConstantTimeCompare([]byte(token), secret) == 1
	}
	return false
}

// deploy plans the app recipe with its recorded settings and starts it.
func (s *Service) deploy(ctx context.Context, settings recipes.AppSettings) (protocol.AppsWebhookResult, error) {
	r, ok := s.Catalog.Get("app")
	if !ok {
		return protocol.AppsWebhookResult{}, internal("The app recipe is missing", errors.New("not in the catalog"))
	}
	inputs := settings.Inputs()
	plan, err := recipes.MakePlan(ctx, r, inputs, s.Probe)
	var blocked *recipes.BlockedError
	if errors.As(err, &blocked) {
		return protocol.AppsWebhookResult{Message: "Not deployed: " + blocked.Reason}, nil
	}
	if err != nil {
		return protocol.AppsWebhookResult{}, internal("Couldn't plan the deploy", err)
	}
	job, err := s.Jobs.Start(ctx, r, inputs, plan.Hash(), "webhook")
	switch {
	case errors.Is(err, jobs.ErrNothingToDo):
		return protocol.AppsWebhookResult{Message: "Already deployed: the newest commit runs."}, nil
	case errors.Is(err, jobs.ErrBusy):
		return protocol.AppsWebhookResult{}, rpc.Errorf(protocol.RpcErrorCodeConflict, "Another job is running. Redeliver the webhook when it is done.")
	case errors.Is(err, jobs.ErrPlanChanged):
		return protocol.AppsWebhookResult{}, rpc.Errorf(protocol.RpcErrorCodeConflict, "The branch moved while planning. Redeliver the webhook.")
	case err != nil:
		return protocol.AppsWebhookResult{}, internal("Couldn't start the deploy", err)
	}
	return protocol.AppsWebhookResult{Started: true, Message: "Deploying " + settings.Name, JobID: &job.ID}, nil
}
