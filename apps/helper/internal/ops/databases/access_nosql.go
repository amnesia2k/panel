package databases

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"

	"panel/helper/internal/execx"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// The panel's account on Redis, Valkey and MongoDB. Like the SQL engines
// it logs in as the engine's administrator, but these have no peer login:
// the helper reaches them on the loopback, which works while the server
// asks no password of local clients (the packaged default). When it does
// (requirepass, an ACL default user with a password, MongoDB with
// authorization on and users already made), the helper says so and stops:
// the panel never reads a database's own password files, and the person
// can add a connection with their own login instead, or type the
// administrator's login for this one call (adminLogin): it goes to the
// client on stdin and is kept nowhere.

const (
	redisCliBin     = "/usr/bin/redis-cli"
	valkeyCliBin    = "/usr/bin/valkey-cli"
	mongoshBin      = "/usr/bin/mongosh"
	defaultRedis    = 6379
	defaultMongo    = 27017
	adminCLITimeout = 20 * time.Second
	// mongoOK and mongoErr bracket mongosh's answer: it keeps going after
	// an error when reading stdin, so the script reports how it ended.
	mongoOK  = "PANEL_OK"
	mongoErr = "PANEL_ERR"
	// mongoAuthFail marks an administrator login MongoDB refused; mongosh
	// stops there, so the script never runs without it.
	mongoAuthFail = "PANEL_AUTHFAIL"
)

func isNoSQL(e protocol.DatabaseAccessEngine) bool {
	return e == protocol.DatabaseAccessEngineRedis || e == protocol.DatabaseAccessEngineValkey || e == protocol.DatabaseAccessEngineMongodb
}

func nosqlTitle(e protocol.DatabaseAccessEngine) string {
	switch e {
	case protocol.DatabaseAccessEngineValkey:
		return "Valkey"
	case protocol.DatabaseAccessEngineMongodb:
		return "MongoDB"
	}
	return "Redis"
}

// redisRules are the ACL rules for each mode. -@dangerous comes last so
// it takes back what @read, @write and @connection would otherwise allow
// (KEYS, FLUSHALL, CONFIG SET, CLIENT KILL...); the write account loses
// @admin too. ~* is every key; no pub/sub channels.
func redisRules(mode protocol.DatabaseAccessMode) string {
	if mode == protocol.DatabaseAccessModeWrite {
		return "~* +@read +@write +@connection -@dangerous -@admin"
	}
	return "~* +@read +@connection -@dangerous"
}

// redisScript is what redis-cli reads on stdin: the account (reset, so
// rules from an earlier run don't linger) and the command that makes it
// survive a restart (persist: ACL SAVE with an aclfile, else CONFIG
// REWRITE into redis.conf).
func redisScript(user, password string, mode protocol.DatabaseAccessMode, persist string) []string {
	return []string{
		fmt.Sprintf("ACL SETUSER %s reset on >%s %s", user, password, redisRules(mode)),
		persist,
	}
}

func redisDropScript(user, persist string) []string {
	return []string{"ACL DELUSER " + user, persist}
}

// mongoRoles: readAnyDatabase and readWriteAnyDatabase cover every
// database but local and config, and neither reads admin.system.users,
// where the password hashes live.
func mongoRoles(mode protocol.DatabaseAccessMode) string {
	if mode == protocol.DatabaseAccessModeWrite {
		return "readWriteAnyDatabase"
	}
	return "readAnyDatabase"
}

// mongoScript is one line, so mongosh reading stdin runs it as a whole
// and the try/catch says how it ended.
func mongoScript(user, password string, mode protocol.DatabaseAccessMode) string {
	return fmt.Sprintf(`try { const a = db.getSiblingDB("admin"); const r = [{ role: "%s", db: "admin" }]; if (a.getUser("%s")) { a.updateUser("%s", { pwd: "%s", roles: r }); } else { a.createUser({ user: "%s", pwd: "%s", roles: r }); } print("%s"); } catch (e) { print("%s " + e.message); }`,
		mongoRoles(mode), user, user, password, user, password, mongoOK, mongoErr)
}

func mongoDropScript(user string) string {
	return fmt.Sprintf(`try { const a = db.getSiblingDB("admin"); if (a.getUser("%s")) { a.dropUser("%s"); print("%s dropped"); } else { print("%s absent"); } } catch (e) { print("%s " + e.message); }`,
		user, user, mongoOK, mongoOK, mongoErr)
}

// nosqlPort is where the engine listens on this server, from discovery,
// or its usual port.
func (s *Service) nosqlPort(ctx context.Context, engine protocol.DatabaseAccessEngine) int {
	want := protocol.DatabaseEngine(engine)
	if s.Listening != nil && s.Processes != nil {
		ports, _ := s.Listening(ctx)
		procs, _ := s.Processes(ctx)
		for _, d := range FromProcesses(ports, procs, s.packages()) {
			if d.Engine == want && d.Host == "127.0.0.1" && d.Port > 0 {
				return d.Port
			}
		}
	}
	if engine == protocol.DatabaseAccessEngineMongodb {
		return defaultMongo
	}
	return defaultRedis
}

// adminLogin is an administrator login the admin typed for one call, on
// a server that asks local clients to log in. Empty when none was given.
type adminLogin struct{ user, password string }

func (l adminLogin) given() bool { return l.password != "" }

// loginFrom checks a typed login. Control characters are refused: the
// login travels as one line of the client's stdin, and a newline would
// start a command of its own.
func loginFrom(user, password *string) (adminLogin, error) {
	var l adminLogin
	if user != nil {
		l.user = *user
	}
	if password != nil {
		l.password = *password
	}
	for _, v := range []string{l.user, l.password} {
		for _, r := range v {
			if r < 0x20 || r == 0x7f {
				return adminLogin{}, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "The administrator login can't contain control characters or line breaks.")
			}
		}
	}
	if l.user != "" && l.password == "" {
		return adminLogin{}, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "Type the administrator's password too.")
	}
	return l, nil
}

// jsString is a JavaScript string literal: JSON's quoting is valid JS.
func jsString(v string) string {
	b, _ := json.Marshal(v)
	return string(b)
}

// redisQuote is an argument redis-cli reads whole: double quotes, with \
// and \" escaped, so spaces and quotes in a password stay inside it.
func redisQuote(v string) string {
	return `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(v) + `"`
}

// prefix is the line that logs in before the script runs.
func (l adminLogin) prefix(engine protocol.DatabaseAccessEngine) string {
	if !l.given() {
		return ""
	}
	if engine == protocol.DatabaseAccessEngineMongodb {
		user := l.user
		if user == "" {
			user = "admin"
		}
		return fmt.Sprintf(`try { db.getSiblingDB("admin").auth(%s, %s); } catch (e) { print("%s " + e.message); quit(1); }`,
			jsString(user), jsString(l.password), mongoAuthFail) + "\n"
	}
	if l.user == "" {
		return "AUTH " + redisQuote(l.password) + "\n"
	}
	return "AUTH " + redisQuote(l.user) + " " + redisQuote(l.password) + "\n"
}

// admin runs a script through the engine's own client as administrator,
// logged in first when the admin typed a login.
func (s *Service) admin(ctx context.Context, engine protocol.DatabaseAccessEngine, port int, login adminLogin, script string) (string, error) {
	run := s.AdminCLI
	if run == nil {
		run = SystemAdminCLI
	}
	out, err := run(ctx, engine, port, login.prefix(engine)+script)
	out = scrub(out, login.password)
	if err != nil {
		msg := scrub(err.Error(), login.password)
		if strings.Contains(msg, mongoAuthFail) {
			return "", s.loginRefusal(engine)
		}
		return "", errors.New(msg)
	}
	if login.given() && engine != protocol.DatabaseAccessEngineMongodb {
		// redis-cli answers AUTH first: OK, or the refusal that the
		// script's own NOAUTH replies then confirm.
		first, rest, _ := strings.Cut(out, "\n")
		if strings.TrimSpace(first) == "OK" {
			return rest, nil
		}
		if needsPassword(first) || strings.Contains(strings.ToLower(first), "invalid") {
			return "", s.loginRefusal(engine)
		}
	}
	return out, nil
}

// needsPassword is how Redis and MongoDB say a local client must log in.
func needsPassword(out string) bool {
	l := strings.ToLower(out)
	return strings.Contains(l, "noauth") || strings.Contains(l, "authentication required") ||
		strings.Contains(l, "requires authentication") || strings.Contains(l, "wrongpass") ||
		strings.Contains(l, "unauthorized")
}

func (s *Service) passwordRefusal(engine protocol.DatabaseAccessEngine) error {
	return rpc.Errorf(protocol.RpcErrorCodeBadRequest,
		"%s on this server asks for a password, and the panel never reads a database's own password files. Type its administrator login when you create the account, or add a connection with your own login instead (Add connection on the Databases page).",
		nosqlTitle(engine))
}

func (s *Service) loginRefusal(engine protocol.DatabaseAccessEngine) error {
	return rpc.Errorf(protocol.RpcErrorCodeBadRequest,
		"%s refused that administrator login. Check the user and password and try again.", nosqlTitle(engine))
}

// redisError finds an error in redis-cli's output, which exits 0 even
// when the server refused a command.
func redisError(out string) string {
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(line), "(error)"))
		// A server started without a config file (a bare container) can't
		// rewrite one: the account works, but only until it restarts. Not
		// worth refusing the account over.
		if strings.Contains(line, "without a config file") {
			continue
		}
		for _, prefix := range []string{"ERR", "NOAUTH", "WRONGPASS", "NOPERM", "WRONGTYPE"} {
			if strings.HasPrefix(line, prefix) {
				return line
			}
		}
	}
	return ""
}

// redisPersist picks how the account survives a restart: ACL SAVE when
// the server keeps users in an aclfile (rewriting redis.conf would then
// be refused), else CONFIG REWRITE.
func (s *Service) redisPersist(ctx context.Context, engine protocol.DatabaseAccessEngine, port int, login adminLogin) (string, error) {
	out, err := s.admin(ctx, engine, port, login, "CONFIG GET aclfile\n")
	if err != nil {
		return "", s.cliFailure(engine, err.Error())
	}
	if needsPassword(out) {
		return "", s.passwordRefusal(engine)
	}
	if msg := redisError(out); msg != "" {
		if strings.Contains(strings.ToLower(msg), "unknown") {
			return "", rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%s is older than 6.0, which has no accounts (ACL). Add a connection with its password instead.", nosqlTitle(engine))
		}
		return "", rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%s refused: %s", nosqlTitle(engine), msg)
	}
	lines := strings.Split(strings.TrimSpace(out), "\n")
	if len(lines) >= 2 && strings.TrimSpace(lines[1]) != "" {
		return "ACL SAVE", nil
	}
	return "CONFIG REWRITE", nil
}

func (s *Service) cliFailure(engine protocol.DatabaseAccessEngine, msg string) error {
	if needsPassword(msg) {
		return s.passwordRefusal(engine)
	}
	return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "Couldn't reach %s as its administrator. Is it installed and running? (%s)", nosqlTitle(engine), lastLine(msg))
}

// nosqlStatements is the preview or the script, with password or the mask.
func (s *Service) nosqlStatements(ctx context.Context, engine protocol.DatabaseAccessEngine, mode protocol.DatabaseAccessMode, password string, port int, login adminLogin) ([]string, error) {
	user := accountName(mode)
	if engine == protocol.DatabaseAccessEngineMongodb {
		return []string{mongoScript(user, password, mode)}, nil
	}
	persist, err := s.redisPersist(ctx, engine, port, login)
	if err != nil {
		return nil, err
	}
	return redisScript(user, password, mode, persist), nil
}

// mongoProbe asks for something only a logged-in administrator may see,
// to tell whether MongoDB has authorization on.
const mongoProbe = `try { db.getSiblingDB("admin").getUsers(); print("` + mongoOK + `"); } catch (e) { print("` + mongoErr + ` " + e.message); }` + "\n"

// nosqlPreview shows the script, and whether creating it will need the
// administrator's login (adminLogin), which the preview itself never asks.
func (s *Service) nosqlPreview(ctx context.Context, p protocol.DatabasesAccessPreviewParams) (protocol.DatabasesAccessPreviewResult, error) {
	port := s.nosqlPort(ctx, p.Engine)
	out := protocol.DatabasesAccessPreviewResult{User: accountName(p.Mode)}
	if p.Engine == protocol.DatabaseAccessEngineMongodb {
		// A mongosh that can't run is reported when creating; the preview
		// still shows what would run.
		probe, err := s.admin(ctx, p.Engine, port, adminLogin{}, mongoProbe)
		out.AdminLogin = err == nil && needsPassword(probe)
		out.Statements = []string{mongoScript(out.User, maskedPassword, p.Mode)}
		return out, nil
	}
	lines, err := s.nosqlStatements(ctx, p.Engine, p.Mode, maskedPassword, port, adminLogin{})
	if err != nil {
		if !isPasswordRefusal(err) {
			return out, err
		}
		// Which of the two commands keeps the account is only known after
		// logging in; both are shown.
		out.AdminLogin = true
		lines = redisScript(out.User, maskedPassword, p.Mode, "ACL SAVE (with an aclfile) or CONFIG REWRITE")
	}
	out.Statements = lines
	return out, nil
}

func isPasswordRefusal(err error) bool {
	return err != nil && strings.Contains(err.Error(), "asks for a password")
}

func (s *Service) nosqlCreate(ctx context.Context, p protocol.DatabasesAccessCreateParams, password string) (protocol.DatabasesAccessCreateResult, error) {
	login, err := loginFrom(p.AdminUser, p.AdminPassword)
	if err != nil {
		return protocol.DatabasesAccessCreateResult{}, err
	}
	port := s.nosqlPort(ctx, p.Engine)
	lines, err := s.nosqlStatements(ctx, p.Engine, p.Mode, password, port, login)
	if err != nil {
		return protocol.DatabasesAccessCreateResult{}, err
	}
	out, err := s.admin(ctx, p.Engine, port, login, strings.Join(lines, "\n")+"\n")
	if err != nil {
		return protocol.DatabasesAccessCreateResult{}, s.cliFailure(p.Engine, scrub(err.Error(), password))
	}
	if err := s.nosqlOutcome(p.Engine, out, password); err != nil {
		return protocol.DatabasesAccessCreateResult{}, err
	}
	// TCP on the loopback: the packaged Unix sockets are only open to the
	// database's own group.
	return protocol.DatabasesAccessCreateResult{User: accountName(p.Mode), Password: password, Host: "127.0.0.1", Port: port}, nil
}

// nosqlOutcome reads how a script ended.
func (s *Service) nosqlOutcome(engine protocol.DatabaseAccessEngine, out, password string) error {
	if needsPassword(out) {
		return s.passwordRefusal(engine)
	}
	if engine == protocol.DatabaseAccessEngineMongodb {
		if i := strings.Index(out, mongoErr); i >= 0 {
			return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "MongoDB refused: %s", scrub(lastLine(out[i+len(mongoErr):]), password))
		}
		if !strings.Contains(out, mongoOK) {
			return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "MongoDB didn't confirm the change: %s", scrub(lastLine(out), password))
		}
		return nil
	}
	if msg := redisError(out); msg != "" {
		return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%s refused: %s", nosqlTitle(engine), scrub(msg, password))
	}
	return nil
}

func (s *Service) nosqlDrop(ctx context.Context, p protocol.DatabasesAccessDropParams) (protocol.DatabasesAccessDropResult, error) {
	port := s.nosqlPort(ctx, p.Engine)
	user := accountName(p.Mode)
	var script string
	if p.Engine == protocol.DatabaseAccessEngineMongodb {
		script = mongoDropScript(user) + "\n"
	} else {
		persist, err := s.redisPersist(ctx, p.Engine, port, adminLogin{})
		if err != nil {
			return protocol.DatabasesAccessDropResult{}, err
		}
		script = strings.Join(redisDropScript(user, persist), "\n") + "\n"
	}
	out, err := s.admin(ctx, p.Engine, port, adminLogin{}, script)
	if err != nil {
		return protocol.DatabasesAccessDropResult{}, s.cliFailure(p.Engine, err.Error())
	}
	if err := s.nosqlOutcome(p.Engine, out, ""); err != nil {
		return protocol.DatabasesAccessDropResult{}, err
	}
	if p.Engine == protocol.DatabaseAccessEngineMongodb {
		return protocol.DatabasesAccessDropResult{Dropped: strings.Contains(out, mongoOK+" dropped")}, nil
	}
	// ACL DELUSER answers with how many accounts it removed.
	first := strings.TrimSpace(strings.SplitN(strings.TrimSpace(out), "\n", 2)[0])
	n, _ := strconv.Atoi(strings.TrimPrefix(first, "(integer) "))
	return protocol.DatabasesAccessDropResult{Dropped: n > 0}, nil
}

// SystemAdminCLI feeds a script to redis-cli/valkey-cli or mongosh on
// stdin (never the command line, where ps would show the password) and
// returns what it printed.
func SystemAdminCLI(ctx context.Context, engine protocol.DatabaseAccessEngine, port int, script string) (string, error) {
	var cmd execx.Cmd
	switch engine {
	case protocol.DatabaseAccessEngineMongodb:
		if _, err := os.Stat(mongoshBin); err != nil {
			return "", fmt.Errorf("mongosh isn't installed (the mongodb-mongosh package)")
		}
		cmd = execx.Cmd{Path: mongoshBin, Args: []string{"--quiet", "--norc", fmt.Sprintf("mongodb://127.0.0.1:%d/admin?directConnection=true", port)}}
	default:
		bin := redisCliBin
		if engine == protocol.DatabaseAccessEngineValkey {
			bin = valkeyCliBin
		}
		if _, err := os.Stat(bin); err != nil {
			// Valkey ships redis-cli compatible names on some systems, and the reverse.
			if bin == valkeyCliBin {
				bin = redisCliBin
			} else {
				bin = valkeyCliBin
			}
		}
		if _, err := os.Stat(bin); err != nil {
			// No client on the server: a Redis in a Docker container keeps
			// its client in the image. Speak to the published port directly.
			return respRun(ctx, port, script)
		}
		cmd = execx.Cmd{Path: bin, Args: []string{"-h", "127.0.0.1", "-p", strconv.Itoa(port)}}
	}
	cmd.Dir, cmd.Timeout, cmd.MaxOutput, cmd.Stdin = "/", adminCLITimeout, maxAdminOutput, []byte(script)
	res, err := execx.Run(ctx, cmd)
	if err != nil {
		return "", err
	}
	out := string(res.Stdout) + string(res.Stderr)
	if res.ExitCode != 0 {
		return "", fmt.Errorf("exit %d: %s", res.ExitCode, strings.TrimSpace(out))
	}
	return out, nil
}
