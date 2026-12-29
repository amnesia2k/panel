// Command panel-helper is the privileged half of Panel. It runs as root,
// listens on a Unix socket that only the panel-api user may connect to, and
// performs a fixed list of operations on the API's behalf.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"os"
	"os/signal"
	"os/user"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	"panel/helper/internal/audit"
	"panel/helper/internal/auth"
	"panel/helper/internal/config"
	"panel/helper/internal/execx"
	"panel/helper/internal/jobs"
	"panel/helper/internal/ops/access"
	"panel/helper/internal/ops/alerts"
	"panel/helper/internal/ops/apps"
	"panel/helper/internal/ops/databases"
	"panel/helper/internal/ops/docker"
	"panel/helper/internal/ops/files"
	"panel/helper/internal/ops/firewall"
	"panel/helper/internal/ops/logs"
	"panel/helper/internal/ops/lsp"
	"panel/helper/internal/ops/recipe"
	"panel/helper/internal/ops/security"
	"panel/helper/internal/ops/services"
	"panel/helper/internal/ops/sites"
	"panel/helper/internal/ops/sshaccess"
	"panel/helper/internal/ops/system"
	"panel/helper/internal/ops/terminal"
	"panel/helper/internal/ops/tools"
	"panel/helper/internal/ops/update"
	"panel/helper/internal/protocol"
	"panel/helper/internal/recipes"
	"panel/helper/internal/rpc"
	"panel/helper/internal/totp"
)

// chpasswdPath sets passwords from "user:password" lines on stdin.
const chpasswdPath = "/usr/sbin/chpasswd" // #nosec G101 -- a command path, not a credential

// version is set at build time with -ldflags "-X main.version=...".
var version = "dev"

func main() {
	// The browser terminal's unit runs this binary as the account, before
	// the login shell: it checks the drop to the account and execs the
	// shell. It must touch nothing of the helper's (no flags, no state).
	if len(os.Args) > 1 && os.Args[1] == "shell-exec" {
		os.Exit(terminal.ShellExec(os.Args[2:]))
	}
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "panel-helper:", err)
		os.Exit(1)
	}
}

func run() error {
	socketPath := flag.String("socket", "/run/panel/helper.sock", "Unix socket path")
	clientUser := flag.String("client-user", "panel", "the only user allowed to connect (the panel-api user)")
	configPath := flag.String("config", "/etc/panel/config.toml", "panel config file (the helper reads [auth] and the [server] port)")
	stateDir := flag.String("state-dir", "/var/lib/panel", "root-owned state: claim token, claimed marker, audit log")
	pamService := flag.String("pam-service", "panel", "PAM service name (/etc/pam.d/<name>)")
	installDir := flag.String("install-dir", "/opt/panel/current", "the panel's current release (Node and the code editor's language servers)")
	showVersion := flag.Bool("version", false, "print version and exit")
	debug := flag.Bool("debug", false, "verbose logging")
	flag.Parse()

	if *showVersion {
		fmt.Println(version)
		return nil
	}

	level := slog.LevelInfo
	if *debug {
		level = slog.LevelDebug
	}
	log := slog.New(slog.NewJSONHandler(os.Stderr, &slog.HandlerOptions{Level: level}))

	u, err := user.Lookup(*clientUser)
	if err != nil {
		return fmt.Errorf("look up client user %q: %w", *clientUser, err)
	}
	uid, err := strconv.ParseUint(u.Uid, 10, 32)
	if err != nil {
		return err
	}
	gid, err := strconv.Atoi(u.Gid)
	if err != nil {
		return err
	}

	ln, err := listen(*socketPath, gid)
	if err != nil {
		return err
	}

	cfg, err := config.Load(*configPath)
	if err != nil {
		return err
	}
	// #nosec G301 -- the API must traverse it to reach its own data dir; the
	// secrets inside (claim token, audit log) are 0600.
	if err := os.MkdirAll(*stateDir, 0o755); err != nil {
		return err
	}
	auditLog, err := audit.Open(filepath.Join(*stateDir, "audit.log"), log)
	if err != nil {
		return fmt.Errorf("open audit log: %w", err)
	}
	defer func() { _ = auditLog.Close() }()

	tickets := auth.NewTickets(time.Now)
	srv := rpc.NewServer(tickets, log)
	// root (uid 0) may also connect, so panelctl can talk to the helper.
	srv.PeerCheck = rpc.RequirePeerUID(uint32(uid), 0)
	srv.OnCall = auth.AuditCalls(auditLog)
	system.New(version).Register(srv)
	security.New().Register(srv)
	authService := &auth.Service{
		Passwords:   &auth.PAM{Service: *pamService},
		Tickets:     tickets,
		Limiter:     auth.NewLimiter(time.Now),
		Claim:       auth.Claim{StateDir: *stateDir},
		Groups:      auth.SystemGroups,
		Audit:       auditLog,
		AllowRoot:   cfg.Auth.AllowRoot,
		AdminGroups: cfg.Auth.AdminGroups,
		IsRoot:      auth.IsRootUser,
		TOTP:        &totp.Store{Dir: filepath.Join(*stateDir, "totp")},
		Issuer:      totpIssuer(),
		IsPerson:    auth.IsPersonAccount,
		// In a transient unit like the recipes' chpasswd: the helper's own
		// sandbox is not where /etc/shadow should be written from.
		SetPassword: func(ctx context.Context, user, password string) error {
			exec := recipes.SystemExecutor{BackupDir: filepath.Join(*stateDir, "job-backups"), JobID: "password"}
			return exec.RunInput(ctx, []string{chpasswdPath}, []byte(user+":"+password+"\n"), io.Discard)
		},
	}
	authService.Register(srv)
	journal, err := jobs.OpenJournal(filepath.Join(*stateDir, "journal.jsonl"), time.Now())
	if err != nil {
		return fmt.Errorf("change journal: %w", err)
	}
	recipeService, err := recipe.New(recipes.SystemProber{
		PanelPortNumber: cfg.Server.Port,
		PanelBase:       cfg.Server.BasePath,
		AdminGroups:     cfg.Auth.AdminGroups,
		AddedKeys:       journal.AddedSSHKeys,
	})
	if err != nil {
		return fmt.Errorf("built-in recipes: %w", err)
	}
	// Fill the upgrade simulation's cache (3 to 4 seconds of apt) ahead of
	// time: now, and after every job (one that installs packages invalidates
	// it), so the setup page doesn't wait for it on the next visit.
	warmUpgradable := func() { go func() { _, _, _ = recipeService.Probe.Upgradable(context.Background()) }() }
	warmUpgradable()
	recipeService.Jobs = &jobs.Runner{
		Journal: journal,
		LogDir:  filepath.Join(*stateDir, "job-logs"),
		Probe:   recipeService.Probe,
		NewExecutor: func(jobID string) recipes.Executor {
			// Not backups/: the installer prunes that folder (database copies
			// per release) on every update.
			return recipes.SystemExecutor{BackupDir: filepath.Join(*stateDir, "job-backups"), JobID: jobID}
		},
		Audit: func(j *jobs.Job) {
			action := "recipe.apply"
			if j.UndoOf != "" {
				action = "job.undo"
			}
			auditLog.Record(audit.Event{
				Action: action, User: j.User, OK: j.State == jobs.StateSucceeded,
				Detail: fmt.Sprintf("%s job %s %s", j.RecipeID, j.ID, j.State),
			})
		},
		OnFinish: func(j *jobs.Job) {
			warmUpgradable()
			// The admin account now exists, so root's setup session has
			// done its one job.
			if j.RecipeID == recipe.AdminUserRecipe && j.UndoOf == "" && j.State == jobs.StateSucceeded {
				authService.EndSetup(j.User, "admin-user job "+j.ID+" succeeded")
			}
		},
	}
	recipeService.Register(srv)
	(&sshaccess.Service{Probe: recipeService.Probe}).Register(srv)
	sitesService := &sites.Service{Probe: recipeService.Probe}
	sitesService.Register(srv)
	(&files.Service{Probe: recipeService.Probe, StateDir: *stateDir, Audit: auditLog.Record, Git: files.SystemGit}).Register(srv)
	servicesService := services.New(auditLog.Record)
	servicesService.Register(srv)
	dockerService := docker.New(auditLog.Record)
	dockerService.Register(srv)
	logs.New().Register(srv)
	tools.New().Register(srv)
	(&tools.ConfigService{
		StateDir: *stateDir,
		RunAs: func(ctx context.Context, user string, argv []string, stdin []byte) ([]byte, error) {
			return recipeService.Probe.RunAsUser(ctx, user, nil, argv, stdin)
		},
	}).Register(srv)
	firewall.New(recipeService.Probe.SSHPorts, auditLog.Record).Register(srv)
	(&update.Service{
		Version: version, StateDir: *stateDir, OptDir: "/opt/panel", Busy: recipeService.Jobs.Busy,
		Run: func(ctx context.Context, path string, args ...string) (execx.Result, error) {
			return execx.Run(ctx, execx.Cmd{Path: path, Args: args, Timeout: 30 * time.Second, MaxOutput: 4096})
		},
	}).Register(srv)
	(&apps.Service{
		Probe: recipeService.Probe, Catalog: recipeService.Catalog, Jobs: recipeService.Jobs, StateDir: *stateDir,
		NewExecutor: func(name string) recipes.Executor {
			return recipes.SystemExecutor{BackupDir: filepath.Join(*stateDir, "job-backups"), JobID: name}
		},
	}).Register(srv)
	(&audit.Viewer{Path: filepath.Join(*stateDir, "audit.log")}).Register(srv)
	(&audit.Recorder{Record: auditLog.Record}).Register(srv)
	accounts := recipes.SystemProber{AdminGroups: cfg.Auth.AdminGroups}
	(&access.Service{
		ConfigPath: *configPath, Record: auditLog.Record,
		SetAllowRoot: authService.SetAllowRoot, EndSessionsOf: authService.EndSessionsOf,
		LoginAdmins: func(ctx context.Context) ([]string, error) { return access.LoginAdmins(ctx, accounts) },
	}).Register(srv)
	(&alerts.Service{
		Units: func(ctx context.Context) (protocol.ServicesListResult, error) {
			return servicesService.List(ctx, rpc.Caller{}, rpc.NoParams{})
		},
		Containers: func(ctx context.Context) (protocol.DockerOverviewResult, error) {
			return dockerService.Overview(ctx, rpc.Caller{}, rpc.NoParams{})
		},
		Sites: func(ctx context.Context) (protocol.SitesListResult, error) {
			return sitesService.List(ctx, rpc.Caller{}, rpc.NoParams{})
		},
	}).Register(srv)
	(&databases.Service{
		Listening:      recipeService.Probe.Listening,
		Processes:      recipeService.Probe.Processes,
		DockerPS:       databases.SystemDockerPS,
		PanelInstalled: func() map[protocol.DatabaseEngine]bool { return databases.PanelInstalled(journal) },
		Query:          databases.SystemQuery,
		// Its own job id, so its backups (none: it writes no files) and
		// unit descriptions say where they came from.
		Apply:      databases.SystemApply(recipes.SystemExecutor{BackupDir: filepath.Join(*stateDir, "job-backups"), JobID: "databases"}),
		InstallDir: *installDir,
		Audit:      auditLog.Record,
		DumpDir:    filepath.Join(*stateDir, "dumps"),
	}).Register(srv)
	lspService := &lsp.Service{
		Inspect:    lsp.FolderInspector(recipeService.Probe),
		Launch:     lsp.SystemLauncher,
		InstallDir: *installDir,
		Audit:      auditLog.Record,
	}
	lspService.Register(srv)
	hostname, _ := os.Hostname()
	terminalService := &terminal.Service{
		StateDir:   *stateDir,
		HelperBin:  terminal.DefaultHelperBin(*installDir),
		Launch:     terminal.SystemLauncher,
		OpenPTY:    terminal.SystemPTY,
		Lookup:     terminal.SystemAccount,
		Stat:       terminal.SystemStat,
		TicketLive: func(ticket string) bool { _, ok := tickets.Get(ticket); return ok },
		// Typing in a terminal keeps the panel login alive, like any call.
		TouchTicket: tickets.Touch,
		SecondStep:  authService.RequireSecondStep,
		Audit:       auditLog.Record,
		Hostname:    hostname,
	}
	terminalService.Register(srv)
	// A logout, a session ended from Settings › Sessions or a password
	// change ends that login's terminals straight away.
	tickets.OnRevoke = terminalService.TicketsChanged
	explorerService := newExplorer(*stateDir, cfg, auditLog.Record, recipeService.Probe)
	explorerService.Register(srv)
	if err := srv.CheckComplete(); err != nil {
		return err
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	go lspService.Run(ctx)
	go terminalService.Run(ctx)
	go explorerService.Run(ctx)
	go recipeService.KeepListsFresh(ctx, recipes.RefreshLists, warmUpgradable, log.Warn)
	log.Info("panel-helper listening", "socket", *socketPath, "version", version, "client_user", *clientUser, "allow_root", cfg.Auth.AllowRoot, "claimed", authService.Claim.Claimed(), "setup_mode", authService.Claim.SetupMode())
	err = srv.Serve(ctx, ln)
	_ = os.Remove(*socketPath)
	log.Info("panel-helper stopped")
	return err
}

// totpIssuer names this server in authenticator apps, so codes for two
// panels don't look the same on one phone.
func totpIssuer() string {
	if host, err := os.Hostname(); err == nil && host != "" {
		return "Panel (" + host + ")"
	}
	return "Panel"
}

// listen creates the socket with mode 0660 and group gid, so only root and
// the panel group can open it. The SO_PEERCRED check is the second layer.
func listen(path string, gid int) (net.Listener, error) {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return nil, err
	}
	// The panel group needs to traverse the directory to reach the socket.
	if err := os.Chown(dir, 0, gid); err != nil {
		return nil, err
	}
	// #nosec G302 -- directory must be traversable by the panel group.
	if err := os.Chmod(dir, 0o750); err != nil {
		return nil, err
	}
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("remove stale socket: %w", err)
	}
	ln, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	// #nosec G302 -- the panel group must be able to connect; SO_PEERCRED is the second check.
	if err := os.Chmod(path, 0o660); err != nil {
		_ = ln.Close()
		return nil, err
	}
	if err := os.Chown(path, 0, gid); err != nil {
		_ = ln.Close()
		return nil, err
	}
	return ln, nil
}
