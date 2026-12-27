package recipes

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Database engines beyond PostgreSQL and MariaDB (TODO.md Phase 7.2):
// MongoDB from its own repository, MySQL, Valkey, Memcached and Redis
// accounts. Like the other database steps, a password the person types is
// never put on a command line (other accounts can read those in /proc),
// and output that might echo it is scrubbed before it reaches the job log.

const (
	// StepGuardPackaged stops the plan on a distribution that doesn't
	// package the software (packagedOn), with the reason, before apt fails
	// half-way with "Unable to locate package".
	StepGuardPackaged StepKind = "guard.packaged"
	// StepServiceReconfigure reloads systemd's unit files, then restarts
	// the unit if it runs: needed after a drop-in in
	// /etc/systemd/system/<unit>.d changes how the service starts. Planned
	// only after an earlier change, like service.restart.
	StepServiceReconfigure StepKind = "service.reconfigure"
	// StepMongoAdmin starts a freshly installed MongoDB and creates its
	// admin account, before the drop-in that turns logins on is written.
	StepMongoAdmin StepKind = "mongodb.admin"
	// StepMongoDatabase creates an account with readWrite on one database,
	// logging in as the admin.
	StepMongoDatabase StepKind = "mongodb.database"
	// StepRedisUser creates a Redis or Valkey ACL account and saves it.
	StepRedisUser StepKind = "redis.user"
	// StepMySQLDatabase is postgres.database for Oracle's MySQL.
	StepMySQLDatabase StepKind = "mysql.database"

	undoServiceReconfigure = "service.reconfigure"
	undoRedisUserDelete    = "redis.user-delete"
)

// Commands of these steps, by absolute path.
const (
	mongoshBin   = "/usr/bin/mongosh"
	mysqlBin     = "/usr/bin/mysql"
	redisCliBin  = "/usr/bin/redis-cli"
	valkeyCliBin = "/usr/bin/valkey-cli"
	mongodUnit   = "mongod.service"
	// mongoDropIn turns logins on (--auth) and keeps MongoDB on this
	// server: options on mongod's command line win over /etc/mongod.conf,
	// which stays the package's own.
	mongoDropIn = "/etc/systemd/system/mongod.service.d/panel.conf"
	mongoURL    = "mongodb://127.0.0.1:27017/admin"
	// mongoStartWait is how long a first start may take: MongoDB sets its
	// data folder up the first time, a few seconds on a small server.
	mongoStartTries = 30
	mongoStartPause = 2 * time.Second
)

var databaseEngineFields = map[StepKind][]string{
	StepGuardPackaged:      {"packages"},
	StepServiceReconfigure: {"unit"},
	StepMongoAdmin:         {"user", "password"},
	StepMongoDatabase:      {"database", "user", "password", "settings"},
	StepRedisUser:          {"user", "password", "settings"},
}

// databaseEngineSettings: the settings each step takes, and their inputs.
var databaseEngineSettings = map[StepKind]map[string]InputType{
	StepMongoDatabase: {"admin_user": InputIdentifier, "admin_password": InputPassword},
	StepRedisUser:     {"own_keys": InputBool},
}

func init() {
	maps.Copy(allowedFields, databaseEngineFields)
	allowedFields[StepMySQLDatabase] = []string{"database", "user", "password"}
	databaseEngines[StepMySQLDatabase] = databaseEngine{Engine: "mysql", Title: "MySQL", Package: "mysql-server", Recipe: "MySQL"}
}

func isDatabaseEngineStep(k StepKind) bool { _, ok := databaseEngineFields[k]; return ok }

func validateDatabaseEngine(s Step, inputs map[string]*Input) error {
	switch s.Kind {
	case StepGuardPackaged:
		if len(s.Packages) == 0 {
			return fmt.Errorf("packages is required")
		}
		for _, p := range s.Packages {
			if _, ok := packagedOn[p]; !ok {
				return fmt.Errorf("packages: the helper doesn't know where %q is packaged", p)
			}
		}
		return nil
	case StepServiceReconfigure:
		if !unitPattern.MatchString(s.Unit) {
			return fmt.Errorf("unit %q isn't a unit name", s.Unit)
		}
		return nil
	case StepMongoAdmin:
		if err := requireRef("user", s.User, inputs, InputIdentifier); err != nil {
			return err
		}
		return requireRef("password", s.Password, inputs, InputPassword)
	}
	if s.Kind == StepMongoDatabase {
		if err := requireRef("database", s.Database, inputs, InputIdentifier); err != nil {
			return err
		}
	}
	if err := requireRef("user", s.User, inputs, InputIdentifier); err != nil {
		return err
	}
	if err := requireRef("password", s.Password, inputs, InputPassword); err != nil {
		return err
	}
	want := databaseEngineSettings[s.Kind]
	for key := range s.Settings {
		if _, ok := want[key]; !ok {
			return fmt.Errorf("settings: %s doesn't take %q", s.Kind, key)
		}
	}
	for _, key := range slices.Sorted(maps.Keys(want)) {
		if err := requireRef("settings."+key, s.Settings[key], inputs, want[key]); err != nil {
			return err
		}
	}
	return nil
}

// packagedOn says where a distribution package is missing, checked on
// packages.debian.org and packages.ubuntu.com in December 2026. Releases
// newer than these all have them, so an unknown codename is let through.
var packagedOn = map[string]func(OSRelease) string{
	// Valkey arrived in Debian 13 and Ubuntu 24.04; Debian 12 has it only
	// in bookworm-backports, which the panel doesn't turn on.
	"valkey-server": func(o OSRelease) string {
		if (o.ID == "debian" && slices.Contains([]string{"buster", "bullseye", "bookworm"}, o.Codename)) ||
			(o.ID == "ubuntu" && slices.Contains([]string{"focal", "jammy"}, o.Codename)) {
			return "Valkey isn't packaged for " + o.Pretty + " (it is from Debian 13 and Ubuntu 24.04). " +
				"Redis works the same for apps (Valkey is a fork of it), or run Valkey in a container."
		}
		return ""
	},
	// Debian ships MariaDB instead of MySQL; Oracle's own repository needs
	// an interactive setup package, which the panel can't answer.
	"mysql-server": func(o OSRelease) string {
		if o.ID == "debian" {
			return "Debian doesn't package MySQL; it ships MariaDB instead, which apps written for MySQL work with. " +
				"Use the MariaDB recipe, or run MySQL in a container."
		}
		return ""
	},
}

func (pl *planner) stepDatabaseEngine(s Step) (bool, error) {
	switch s.Kind {
	case StepGuardPackaged:
		return true, pl.guardPackaged(s)
	case StepServiceReconfigure:
		if pl.settingsChanged() {
			pl.change(Change{Kind: s.Kind, Unit: s.Unit, Summary: "Reload systemd's unit files, then restart " + s.Unit + " so it uses the new settings"})
		}
		return true, nil
	case StepMongoAdmin:
		return true, pl.mongoAdmin(s)
	case StepMongoDatabase:
		return true, pl.mongoDatabase(s)
	case StepRedisUser:
		return true, pl.redisUser(s)
	}
	return false, nil
}

func (pl *planner) guardPackaged(s Step) error {
	osr, err := pl.probe.OS(pl.ctx)
	if err != nil {
		return err
	}
	for _, p := range s.Packages {
		if reason := packagedOn[p](osr); reason != "" {
			return &BlockedError{Reason: reason}
		}
	}
	return nil
}

// checkASCIIPassword keeps passwords to printable ASCII, which every
// engine and driver reads the same way.
func checkASCIIPassword(field, password string) error {
	if password == "" {
		return InputErrors{{Field: field, Message: "Enter a password for the new account"}}
	}
	for _, r := range password {
		if r < ' ' || r > '~' {
			return InputErrors{{Field: field, Message: "Use letters, digits and ASCII symbols only"}}
		}
	}
	return nil
}

func (pl *planner) mongoAdmin(s Step) error {
	_, _, configured, err := pl.probe.ReadFile(pl.ctx, mongoDropIn)
	if err != nil {
		return err
	}
	if configured {
		pl.unchanged("MongoDB asks for a login, and its admin account was made when the panel installed it")
		return nil
	}
	installed, err := pl.packages()
	if err != nil {
		return err
	}
	if installed["mongodb-org-server"] {
		return &BlockedError{Reason: "MongoDB is already installed here, set up without the panel. " +
			"The panel leaves an existing MongoDB's accounts and settings as they are."}
	}
	user := pl.values[refName(s.User)].(string)
	field := refName(s.Password)
	password := pl.values[field].(string)
	if err := checkASCIIPassword(field, password); err != nil {
		return err
	}
	pl.change(Change{Kind: s.Kind, User: user, Secret: password,
		Summary: "Start MongoDB and create its admin account " + user + " with the password you entered, before logins are required"})
	return nil
}

func (pl *planner) mongoDatabase(s Step) error {
	installed, err := pl.packages()
	if err != nil {
		return err
	}
	if !installed["mongodb-org-server"] {
		return &BlockedError{Reason: "MongoDB isn't installed. Apply MongoDB first."}
	}
	db := pl.values[refName(s.Database)].(string)
	user := pl.values[refName(s.User)].(string)
	field := refName(s.Password)
	password := pl.values[field].(string)
	if err := checkASCIIPassword(field, password); err != nil {
		return err
	}
	adminField := refName(s.Settings["admin_password"])
	adminPassword := pl.values[adminField].(string)
	if adminPassword == "" {
		return InputErrors{{Field: adminField, Message: "Enter the MongoDB admin password"}}
	}
	admin := pl.values[refName(s.Settings["admin_user"])].(string)
	// MongoDB only answers "does this account exist" after a login, so the
	// plan can't tell; applying keeps an existing account as it is.
	pl.change(Change{Kind: s.Kind, Database: db, User: user, Secret: password, AdminSecret: adminPassword,
		Settings: map[string]string{"admin_user": admin},
		Summary:  fmt.Sprintf("Log in to MongoDB as %s and create the account %s with readWrite on the database %s (an existing account is left as it is)", admin, user, db)})
	return nil
}

// redisEngine is the Redis-protocol server installed here: "valkey",
// "redis", or "" for none.
func redisEngine(installed map[string]bool) string {
	switch {
	case installed["valkey-server"]:
		return "valkey"
	case installed["redis-server"]:
		return "redis"
	}
	return ""
}

func (pl *planner) redisUser(s Step) error {
	installed, err := pl.packages()
	if err != nil {
		return err
	}
	engine := redisEngine(installed)
	if engine == "" {
		return &BlockedError{Reason: "Neither Redis nor Valkey is installed. Apply Redis or Valkey first."}
	}
	title := map[string]string{"redis": "Redis", "valkey": "Valkey"}[engine]
	user := pl.values[refName(s.User)].(string)
	if user == "default" {
		return InputErrors{{Field: refName(s.User), Message: "default is the built-in account; pick another name"}}
	}
	exists, err := pl.probe.DatabaseHas(pl.ctx, engine, "user", user)
	if err != nil {
		return err
	}
	if exists {
		pl.unchanged(fmt.Sprintf("The %s account %s exists; its password and rights are left as they are", title, user))
		return nil
	}
	field := refName(s.Password)
	password := pl.values[field].(string)
	if err := checkASCIIPassword(field, password); err != nil {
		return err
	}
	keys, scope := "~*", "every key"
	if pl.values[refName(s.Settings["own_keys"])].(bool) {
		keys, scope = "~"+user+":*", "keys starting with "+user+":"
	}
	pl.change(Change{Kind: s.Kind, User: user, Secret: password, Target: engine,
		Settings: map[string]string{"keys": keys},
		Summary: fmt.Sprintf("Create the %s account %s with the password you entered, for %s, without admin or dangerous commands, and save it in %s's settings",
			title, user, scope, title)})
	return nil
}

func (a *Applier) applyDatabaseEngine(ctx context.Context, c Change, out io.Writer) (Undo, bool, error) {
	switch c.Kind {
	case StepServiceReconfigure:
		undo := Undo{Kind: undoServiceReconfigure, Unit: c.Unit, Summary: "Reload systemd's unit files and restart " + c.Unit + " with the restored settings"}
		if err := a.reconfigure(ctx, c.Unit, out); err != nil {
			return undo, true, err
		}
		// systemd reports mongod started before it listens (a few seconds
		// on a small server); the job, and the next recipe, need it ready.
		if c.Unit == mongodUnit {
			return undo, true, a.waitForMongo(ctx, out)
		}
		return undo, true, nil
	case StepMongoAdmin:
		undo := Undo{Kind: undoNone, Summary: "The admin account stays in MongoDB's data folder (/var/lib/mongodb), which removing MongoDB's packages keeps."}
		return undo, true, a.applyMongoAdmin(ctx, c, out)
	case StepMongoDatabase:
		undo := Undo{Kind: undoNone, Summary: keepDatabaseUndo}
		return undo, true, a.applyMongoDatabase(ctx, c, out)
	case StepRedisUser:
		undo := Undo{Kind: undoRedisUserDelete, User: c.User, Target: c.Target, Summary: "Delete the account " + c.User}
		return undo, true, a.applyRedisUser(ctx, c, out)
	}
	return Undo{}, false, nil
}

func (a *Applier) revertDatabaseEngine(ctx context.Context, u Undo, out io.Writer) (bool, error) {
	switch u.Kind {
	case undoServiceReconfigure:
		return true, a.reconfigure(ctx, u.Unit, out)
	case undoRedisUserDelete:
		if !identifierPattern.MatchString(u.User) {
			return true, fmt.Errorf("bad account name")
		}
		if err := a.redisCommands(ctx, u.Target, "ACL DELUSER "+u.User+"\n", "", out); err != nil {
			return true, err
		}
		return true, a.saveRedisACL(ctx, u.Target, out)
	}
	return false, nil
}

func (a *Applier) reconfigure(ctx context.Context, unit string, out io.Writer) error {
	if err := a.Exec.Run(ctx, []string{systemctl, "daemon-reload"}, out); err != nil {
		return err
	}
	return a.Exec.Run(ctx, []string{systemctl, "try-restart", unit}, out)
}

// runScrubbed runs a client with a script that holds secrets on stdin and
// copies what it printed to out with every secret blanked, as typed and as
// quoted in the script: a client that echoes a failing statement mustn't
// put a password in the job log.
func (a *Applier) runScrubbed(ctx context.Context, argv []string, stdin string, secrets []string, out io.Writer) error {
	var buf bytes.Buffer
	err := a.Exec.RunInput(ctx, argv, []byte(stdin), &buf)
	_, _ = io.WriteString(out, scrub(buf.String(), secrets))
	return err
}

// scrub blanks each secret and the forms the scripts quote it in.
func scrub(text string, secrets []string) string {
	for _, s := range secrets {
		if s == "" {
			continue
		}
		quotedJS := jsString(s)
		quotedSQL := mysqlString(s)
		for _, form := range []string{quotedJS[1 : len(quotedJS)-1], quotedSQL[1 : len(quotedSQL)-1], s} {
			text = strings.ReplaceAll(text, form, "********")
		}
	}
	return text
}

// jsString is s as a JSON string, the form scrub also blanks.
func jsString(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}

// mongoParamsCode reads the values a script needs from stdin (base64 of
// their JSON) into p. The code itself is fixed and goes in --eval: no value
// is ever spliced into JavaScript source, so none can end a string or add
// code, and no password is on the command line where ps would show it.
const mongoParamsCode = `const p = JSON.parse(Buffer.from(require("fs").readFileSync(0, "utf8").trim(), "base64").toString("utf8"));
`

// runMongoScript runs body with params through mongosh's --eval, which
// exits non-zero when the script throws. A script piped to stdin instead
// runs line by line like the interactive shell: a failed line (a wrong
// admin password, a statement split over lines) is printed, the rest goes
// on, and mongosh still exits 0, so the job said "applied" with no account
// made.
func (a *Applier) runMongoScript(ctx context.Context, params map[string]string, body string, secrets []string, out io.Writer) error {
	b, _ := json.Marshal(params)
	encoded := base64.StdEncoding.EncodeToString(b)
	argv := []string{mongoshBin, "--quiet", "--norc", "--eval", mongoParamsCode + body, mongoURL}
	return a.runScrubbed(ctx, argv, encoded+"\n", append(secrets, encoded), out)
}

func (a *Applier) waitForMongo(ctx context.Context, out io.Writer) error {
	ping := []string{mongoshBin, "--quiet", "--norc", "--eval", "db.runCommand({ping: 1}).ok", mongoURL}
	for i := 0; ; i++ {
		if err := a.Exec.Run(ctx, ping, io.Discard); err == nil {
			return nil
		}
		if i == mongoStartTries {
			return fmt.Errorf("MongoDB didn't start answering on 127.0.0.1:27017; see journalctl -u mongod")
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(mongoStartPause):
		}
		_, _ = fmt.Fprintln(out, "Waiting for MongoDB to start…")
	}
}

func (a *Applier) applyMongoAdmin(ctx context.Context, c Change, out io.Writer) error {
	if !identifierPattern.MatchString(c.User) {
		return fmt.Errorf("bad account name")
	}
	if err := a.Exec.Run(ctx, []string{systemctl, "start", mongodUnit}, out); err != nil {
		return err
	}
	if err := a.waitForMongo(ctx, out); err != nil {
		return err
	}
	// Logins aren't required yet, so no password is needed to make the
	// first account. updateUser covers a data folder kept from an earlier
	// install: the person's new password is the one that counts.
	return a.runMongoScript(ctx, map[string]string{"user": c.User, "pwd": c.Secret}, `const admin = db.getSiblingDB("admin");
const roles = [{ role: "root", db: "admin" }];
if (admin.getUser(p.user)) { admin.updateUser(p.user, { pwd: p.pwd, roles }); print("Updated the admin account " + p.user); }
else { admin.createUser({ user: p.user, pwd: p.pwd, roles }); print("Created the admin account " + p.user); }
`, []string{c.Secret}, out)
}

func (a *Applier) applyMongoDatabase(ctx context.Context, c Change, out io.Writer) error {
	admin := c.Settings["admin_user"]
	if !identifierPattern.MatchString(c.User) || !identifierPattern.MatchString(c.Database) || !identifierPattern.MatchString(admin) {
		return fmt.Errorf("bad database or account name")
	}
	if err := a.waitForMongo(ctx, out); err != nil {
		return err
	}
	params := map[string]string{"admin": admin, "adminPwd": c.AdminSecret, "db": c.Database, "user": c.User, "pwd": c.Secret}
	// auth() throws on a wrong password in mongosh 2; the check covers a
	// shell that returns a failed result instead.
	return a.runMongoScript(ctx, params, `const login = db.getSiblingDB("admin").auth(p.admin, p.adminPwd);
if (!login || login.ok !== 1) { throw new Error("The admin login failed: check the MongoDB admin name and password"); }
const target = db.getSiblingDB(p.db);
if (target.getUser(p.user)) { print("The account " + p.user + " exists; it is left as it is"); }
else { target.createUser({ user: p.user, pwd: p.pwd, roles: [{ role: "readWrite", db: p.db }] }); print("Created the account " + p.user); }
`, []string{c.Secret, c.AdminSecret}, out)
}

// redisErrorLine matches the replies redis-cli prints for a failed command
// when its output isn't a terminal.
var redisErrorLine = regexp.MustCompile(`(?m)^(\(error\) )?(ERR|NOAUTH|WRONGPASS|NOPERM|WRONGTYPE)\b.*$`)

func redisCli(engine string) string {
	if engine == "valkey" {
		return valkeyCliBin
	}
	return redisCliBin
}

// redisCommands sends commands to the local server and fails on an error
// reply, which redis-cli doesn't always turn into an exit code. secret is
// blanked from what is shown.
func (a *Applier) redisCommands(ctx context.Context, engine, commands, secret string, out io.Writer) error {
	var buf bytes.Buffer
	err := a.Exec.RunInput(ctx, []string{redisCli(engine), "-h", "127.0.0.1", "-p", "6379"}, []byte(commands), &buf)
	text := scrub(buf.String(), []string{secret})
	_, _ = io.WriteString(out, text)
	if err != nil {
		return err
	}
	if m := redisErrorLine.FindString(text); m != "" {
		return fmt.Errorf("%s refused: %s", engine, strings.TrimPrefix(m, "(error) "))
	}
	return nil
}

// redisVersion reads redis_version (or valkey_version) from INFO; 0, 0
// when it can't tell.
func redisVersion(info string) (int, int) {
	for _, line := range strings.Split(info, "\n") {
		key, value, ok := strings.Cut(strings.TrimSpace(line), ":")
		if !ok || (key != "redis_version" && key != "valkey_version") {
			continue
		}
		parts := strings.SplitN(value, ".", 3)
		if len(parts) < 2 {
			return 0, 0
		}
		major, err1 := strconv.Atoi(parts[0])
		minor, err2 := strconv.Atoi(parts[1])
		if err1 != nil || err2 != nil {
			return 0, 0
		}
		return major, minor
	}
	return 0, 0
}

// redisACLRule is what the account may do: every command but the admin
// and dangerous ones (CONFIG, ACL, FLUSHALL, KEYS, DEBUG, SHUTDOWN...),
// plus INFO, which queue libraries read. &* (all Pub/Sub channels) exists
// from Redis 6.2; Redis 7 and Valkey give no channels without it.
func redisACLRule(user, passwordHash, keys string, major, minor int) string {
	channels := ""
	if major > 6 || (major == 6 && minor >= 2) {
		channels = " &*"
	}
	return fmt.Sprintf("ACL SETUSER %s reset on #%s %s%s +@all -@admin -@dangerous +info\n", user, passwordHash, keys, channels)
}

var redisKeysPattern = regexp.MustCompile(`^~([a-z_][a-z0-9_]{0,31}:)?\*$`)

func (a *Applier) applyRedisUser(ctx context.Context, c Change, out io.Writer) error {
	keys := c.Settings["keys"]
	if !identifierPattern.MatchString(c.User) || !redisKeysPattern.MatchString(keys) || (c.Target != "redis" && c.Target != "valkey") {
		return fmt.Errorf("bad account settings")
	}
	var info bytes.Buffer
	_ = a.Exec.Run(ctx, []string{redisCli(c.Target), "-h", "127.0.0.1", "-p", "6379", "INFO", "server"}, &info)
	major, minor := redisVersion(info.String())
	// #<sha256> gives the server the password's hash, never the password.
	sum := sha256.Sum256([]byte(c.Secret))
	if err := a.redisCommands(ctx, c.Target, redisACLRule(c.User, hex.EncodeToString(sum[:]), keys, major, minor), c.Secret, out); err != nil {
		return err
	}
	return a.saveRedisACL(ctx, c.Target, out)
}

// saveRedisACL keeps accounts across restarts: ACL SAVE when the server
// reads them from an aclfile, otherwise CONFIG REWRITE, which writes them
// as "user" lines into its own config file (redis.conf or valkey.conf).
func (a *Applier) saveRedisACL(ctx context.Context, engine string, out io.Writer) error {
	var conf bytes.Buffer
	if err := a.Exec.Run(ctx, []string{redisCli(engine), "-h", "127.0.0.1", "-p", "6379", "CONFIG", "GET", "aclfile"}, &conf); err != nil {
		return err
	}
	lines := strings.Fields(conf.String())
	if len(lines) >= 2 && lines[0] == "aclfile" && lines[1] != "" {
		return a.redisCommands(ctx, engine, "ACL SAVE\n", "", out)
	}
	return a.redisCommands(ctx, engine, "CONFIG REWRITE\n", "", out)
}

// mysqlString quotes a password for a MySQL string literal. Passwords are
// printable ASCII (checked when planning), so only \ and ' need escaping.
func mysqlString(s string) string {
	return "'" + strings.NewReplacer(`\`, `\\`, `'`, `\'`).Replace(s) + "'"
}

// mysqlSQL can't send a hash like the MariaDB step: MySQL 8 dropped
// IDENTIFIED BY PASSWORD, and its caching_sha2_password hashes are salted
// per account. The password goes on stdin, and the output is scrubbed.
func mysqlSQL(c Change) string {
	var b strings.Builder
	if c.NewDatabase {
		fmt.Fprintf(&b, "CREATE DATABASE `%s` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;\n", c.Database)
	}
	if c.NewUser {
		fmt.Fprintf(&b, "CREATE USER '%s'@'localhost' IDENTIFIED WITH caching_sha2_password BY %s;\n", c.User, mysqlString(c.Secret))
	}
	fmt.Fprintf(&b, "GRANT ALL PRIVILEGES ON `%s`.* TO '%s'@'localhost';\n", c.Database, c.User)
	return b.String()
}
