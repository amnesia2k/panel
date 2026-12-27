package databases

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"math/big"
	"strconv"
	"strings"

	"panel/helper/internal/audit"
	"panel/helper/internal/protocol"
	"panel/helper/internal/recipes"
	"panel/helper/internal/rpc"
)

// fieldSep splits psql's unaligned output. A control character no
// database or schema name the panel accepts can hold (see safeName).
const fieldSep = "\x1f"

// passwordLength and passwordChars: 32 letters and digits is ~190 bits,
// and needs no quoting anywhere it goes (SQL, a connection string).
const (
	passwordLength = 32
	passwordChars  = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
	maskedPassword = "********"
)

// systemSchemas hold the server's own accounts and settings. The panel's
// account never gets rights there: reading mysql.user or pg_authid gives
// away every password hash, and writing it gives away the server.
var mysqlSystemSchemas = map[string]bool{"mysql": true, "information_schema": true, "performance_schema": true, "sys": true}

// accountName is the panel's login for each mode. Two accounts, so a
// read-only connection can never be quietly upgraded by a grant.
func accountName(mode protocol.DatabaseAccessMode) string {
	if mode == protocol.DatabaseAccessModeWrite {
		return "panel_rw"
	}
	return "panel_ro"
}

func engineTitle(e protocol.DatabaseAccessEngine) string {
	switch e {
	case protocol.DatabaseAccessEnginePostgresql:
		return "PostgreSQL"
	case protocol.DatabaseAccessEngineMariadb:
		return "MariaDB"
	case protocol.DatabaseAccessEngineMysql:
		return "MySQL"
	}
	return nosqlTitle(e)
}

// safeName refuses names with control characters: they can't be quoted
// into a psql \connect line, and no app names a database that way.
func safeName(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if r < ' ' || r == 0x7f {
			return false
		}
	}
	return true
}

func pgIdent(s string) string { return `"` + strings.ReplaceAll(s, `"`, `""`) + `"` }

func mysqlIdent(s string) string { return "`" + strings.ReplaceAll(s, "`", "``") + "`" }

// mysqlGrantDB quotes a database name for GRANT ... ON `db`.*, where _
// and % are wildcards: "my_app" would also match "myXapp".
func mysqlGrantDB(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, "_", `\_`)
	s = strings.ReplaceAll(s, "%", `\%`)
	return mysqlIdent(s)
}

// pgSchema is one schema and the roles that create tables in it, whose
// future tables the default privileges cover.
type pgSchema struct {
	Name   string
	Owners []string
}

type pgDatabase struct {
	Name    string
	Schemas []pgSchema
}

// pgScript builds the psql script for the access account. password is
// the SCRAM verifier (never the password itself) or the mask for the
// preview.
//
// Rights are granted per schema in every database, on every PostgreSQL
// version, instead of through pg_read_all_data/pg_write_all_data (14+):
// those roles also read pg_catalog.pg_authid, the password hashes of
// every role on the server.
func pgScript(user, password string, mode protocol.DatabaseAccessMode, dbs []pgDatabase) []string {
	u := pgIdent(user)
	lines := []string{
		fmt.Sprintf("DO $$BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '%s') THEN CREATE ROLE %s; END IF; END$$;", user, u),
		fmt.Sprintf("ALTER ROLE %s WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '%s';", u, password),
	}
	tables, sequences := "SELECT", "SELECT"
	if mode == protocol.DatabaseAccessModeWrite {
		tables, sequences = "SELECT, INSERT, UPDATE, DELETE", "USAGE, SELECT, UPDATE"
	}
	for _, db := range dbs {
		lines = append(lines,
			`\connect `+pgIdent(db.Name),
			fmt.Sprintf("GRANT CONNECT ON DATABASE %s TO %s;", pgIdent(db.Name), u))
		for _, sc := range db.Schemas {
			s := pgIdent(sc.Name)
			lines = append(lines,
				fmt.Sprintf("GRANT USAGE ON SCHEMA %s TO %s;", s, u),
				fmt.Sprintf("GRANT %s ON ALL TABLES IN SCHEMA %s TO %s;", tables, s, u),
				fmt.Sprintf("GRANT %s ON ALL SEQUENCES IN SCHEMA %s TO %s;", sequences, s, u))
			// Tables an app creates later: only the creating role's
			// defaults apply, so set them for each role that owns tables
			// here. Creating the account again refreshes everything.
			for _, owner := range sc.Owners {
				lines = append(lines, fmt.Sprintf("ALTER DEFAULT PRIVILEGES FOR ROLE %s IN SCHEMA %s GRANT %s ON TABLES TO %s;", pgIdent(owner), s, tables, u))
			}
		}
	}
	return lines
}

// pgDropScript removes the account. REASSIGN OWNED first: on PostgreSQL
// before 15 anyone may create tables in public, so panel_rw might own one
// an app now relies on, and DROP OWNED would delete it. Moved to postgres,
// it stays.
func pgDropScript(user string, dbs []string) []string {
	u := pgIdent(user)
	var lines []string
	for _, db := range dbs {
		lines = append(lines, `\connect `+pgIdent(db), fmt.Sprintf("REASSIGN OWNED BY %s TO postgres;", u), fmt.Sprintf("DROP OWNED BY %s;", u))
	}
	return append(lines, `\connect postgres`, fmt.Sprintf("DROP ROLE IF EXISTS %s;", u))
}

// mysqlHosts: the socket logs in as 'localhost', TCP to 127.0.0.1 as
// '127.0.0.1' when the server skips name resolution.
var mysqlHosts = []string{"localhost", "127.0.0.1"}

// mysqlScript builds the access account's statements. identified is the
// IDENTIFIED clause ("BY PASSWORD '*hash'" on MariaDB, "BY 'password'" on
// MySQL 8, which no longer accepts a stored hash in that form) or its
// masked preview. Grants are per database, never *.*, which would include
// the mysql schema (password hashes, and the server itself for writes).
func mysqlScript(user, identified string, mode protocol.DatabaseAccessMode, dbs []string) []string {
	rights := "SELECT, SHOW VIEW"
	if mode == protocol.DatabaseAccessModeWrite {
		rights = "SELECT, SHOW VIEW, INSERT, UPDATE, DELETE"
	}
	var lines []string
	for _, h := range mysqlHosts {
		acct := fmt.Sprintf("'%s'@'%s'", user, h)
		lines = append(lines,
			fmt.Sprintf("CREATE USER IF NOT EXISTS %s IDENTIFIED %s;", acct, identified),
			fmt.Sprintf("ALTER USER %s IDENTIFIED %s;", acct, identified),
			// Start from nothing, so a database dropped since keeps no grant.
			fmt.Sprintf("REVOKE ALL PRIVILEGES, GRANT OPTION FROM %s;", acct))
		for _, db := range dbs {
			lines = append(lines, fmt.Sprintf("GRANT %s ON %s.* TO %s;", rights, mysqlGrantDB(db), acct))
		}
	}
	return lines
}

func mysqlDropScript(user string) []string {
	accts := make([]string, len(mysqlHosts))
	for i, h := range mysqlHosts {
		accts[i] = fmt.Sprintf("'%s'@'%s'", user, h)
	}
	return []string{"DROP USER IF EXISTS " + strings.Join(accts, ", ") + ";"}
}

func mysqlIdentified(engine protocol.DatabaseAccessEngine, password string) string {
	if password == maskedPassword {
		return "BY '" + maskedPassword + "'"
	}
	if engine == protocol.DatabaseAccessEngineMariadb {
		return "BY PASSWORD '" + recipes.MySQLNativeHash(password) + "'"
	}
	return "BY '" + password + "'"
}

func validAccess(engine protocol.DatabaseAccessEngine, mode protocol.DatabaseAccessMode) error {
	switch engine {
	case protocol.DatabaseAccessEnginePostgresql, protocol.DatabaseAccessEngineMysql, protocol.DatabaseAccessEngineMariadb,
		protocol.DatabaseAccessEngineRedis, protocol.DatabaseAccessEngineValkey, protocol.DatabaseAccessEngineMongodb:
	default:
		return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "The panel can't create its account on %q yet.", engine)
	}
	if mode != protocol.DatabaseAccessModeRead && mode != protocol.DatabaseAccessModeWrite {
		return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "Choose read or write access.")
	}
	return nil
}

// query wraps s.Query with an answer the page can show.
func (s *Service) query(ctx context.Context, engine protocol.DatabaseAccessEngine, db, sql string) ([][]string, error) {
	out, err := s.Query(ctx, engine, db, sql)
	if err != nil {
		return nil, rpc.Errorf(protocol.RpcErrorCodeBadRequest,
			"Couldn't log in to %s as its administrator. Is it installed and running? (%s)", engineTitle(engine), lastLine(err.Error()))
	}
	sep := "\t"
	if engine == protocol.DatabaseAccessEnginePostgresql {
		sep = fieldSep
	}
	var rows [][]string
	for _, line := range strings.Split(strings.TrimRight(out, "\n"), "\n") {
		if line != "" {
			rows = append(rows, strings.Split(line, sep))
		}
	}
	return rows, nil
}

func lastLine(s string) string {
	s = strings.TrimSpace(s)
	if i := strings.LastIndex(s, "\n"); i >= 0 {
		return s[i+1:]
	}
	return s
}

// pgDatabases lists the databases an account can be granted into.
func (s *Service) pgDatabases(ctx context.Context) ([]string, error) {
	rows, err := s.query(ctx, protocol.DatabaseAccessEnginePostgresql, "",
		"SELECT datname FROM pg_database WHERE datallowconn AND NOT datistemplate ORDER BY datname")
	if err != nil {
		return nil, err
	}
	var dbs []string
	for _, r := range rows {
		if safeName(r[0]) {
			dbs = append(dbs, r[0])
		}
	}
	return dbs, nil
}

// pgSchemasQuery lists the app schemas of the current database with the
// roles owning tables there (and the database's owner, who usually
// creates them). Roles starting with pg_ are built in and can't own
// default privileges.
const pgSchemasQuery = `SELECT n.nspname, o.rolname FROM pg_namespace n
CROSS JOIN LATERAL (SELECT DISTINCT r.rolname FROM pg_roles r WHERE r.oid IN (
  SELECT c.relowner FROM pg_class c WHERE c.relnamespace = n.oid
  UNION SELECT d.datdba FROM pg_database d WHERE d.datname = current_database())) o
WHERE n.nspname NOT LIKE 'pg\_%' AND n.nspname <> 'information_schema' AND o.rolname NOT LIKE 'pg\_%'
ORDER BY 1, 2`

func (s *Service) pgPlan(ctx context.Context) ([]pgDatabase, error) {
	names, err := s.pgDatabases(ctx)
	if err != nil {
		return nil, err
	}
	var dbs []pgDatabase
	for _, name := range names {
		rows, err := s.query(ctx, protocol.DatabaseAccessEnginePostgresql, name, pgSchemasQuery)
		if err != nil {
			return nil, err
		}
		db := pgDatabase{Name: name}
		for _, r := range rows {
			if len(r) != 2 || !safeName(r[0]) || !safeName(r[1]) {
				continue
			}
			if n := len(db.Schemas); n == 0 || db.Schemas[n-1].Name != r[0] {
				db.Schemas = append(db.Schemas, pgSchema{Name: r[0]})
			}
			last := &db.Schemas[len(db.Schemas)-1]
			last.Owners = append(last.Owners, r[1])
		}
		dbs = append(dbs, db)
	}
	return dbs, nil
}

func (s *Service) mysqlDatabases(ctx context.Context, engine protocol.DatabaseAccessEngine) ([]string, error) {
	rows, err := s.query(ctx, engine, "", "SELECT schema_name FROM information_schema.schemata ORDER BY schema_name")
	if err != nil {
		return nil, err
	}
	var dbs []string
	for _, r := range rows {
		if safeName(r[0]) && !mysqlSystemSchemas[r[0]] {
			dbs = append(dbs, r[0])
		}
	}
	return dbs, nil
}

// statements is the script for engine, with password (or the mask).
func (s *Service) statements(ctx context.Context, engine protocol.DatabaseAccessEngine, mode protocol.DatabaseAccessMode, password string) ([]string, error) {
	user := accountName(mode)
	if engine == protocol.DatabaseAccessEnginePostgresql {
		dbs, err := s.pgPlan(ctx)
		if err != nil {
			return nil, err
		}
		verifier := password
		if password != maskedPassword {
			if verifier, err = recipes.ScramSHA256(password); err != nil {
				return nil, err
			}
		}
		return pgScript(user, verifier, mode, dbs), nil
	}
	dbs, err := s.mysqlDatabases(ctx, engine)
	if err != nil {
		return nil, err
	}
	return mysqlScript(user, mysqlIdentified(engine, password), mode, dbs), nil
}

// AccessPreview shows exactly what AccessCreate would run.
func (s *Service) AccessPreview(ctx context.Context, _ rpc.Caller, p protocol.DatabasesAccessPreviewParams) (protocol.DatabasesAccessPreviewResult, error) {
	if err := validAccess(p.Engine, p.Mode); err != nil {
		return protocol.DatabasesAccessPreviewResult{}, err
	}
	if isNoSQL(p.Engine) {
		return s.nosqlPreview(ctx, p)
	}
	lines, err := s.statements(ctx, p.Engine, p.Mode, maskedPassword)
	if err != nil {
		return protocol.DatabasesAccessPreviewResult{}, err
	}
	return protocol.DatabasesAccessPreviewResult{User: accountName(p.Mode), Statements: lines}, nil
}

// AccessCreate creates (or, when it exists, resets) the panel's account
// and hands its new password to the API, which stores it encrypted. The
// person never sees it: they log in to the panel, the panel to the
// database.
func (s *Service) AccessCreate(ctx context.Context, c rpc.Caller, p protocol.DatabasesAccessCreateParams) (out protocol.DatabasesAccessCreateResult, err error) {
	if err := validAccess(p.Engine, p.Mode); err != nil {
		return out, err
	}
	user := accountName(p.Mode)
	defer func() {
		s.record(audit.Event{Action: "databases.access", User: c.User, OK: err == nil,
			Detail: fmt.Sprintf("create %s on %s", user, engineTitle(p.Engine))})
	}()
	newPassword := s.NewPassword
	if newPassword == nil {
		newPassword = randomPassword
	}
	password, err := newPassword()
	if err != nil {
		return out, err
	}
	if isNoSQL(p.Engine) {
		return s.nosqlCreate(ctx, p, password)
	}
	lines, err := s.statements(ctx, p.Engine, p.Mode, password)
	if err != nil {
		return out, err
	}
	if err := s.Apply(ctx, p.Engine, strings.Join(lines, "\n")+"\n"); err != nil {
		return out, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%s refused the account: %s", engineTitle(p.Engine), scrub(lastLine(err.Error()), password))
	}
	out = protocol.DatabasesAccessCreateResult{User: user, Password: password, Host: "127.0.0.1"}
	if p.Engine == protocol.DatabaseAccessEnginePostgresql {
		rows, err := s.query(ctx, p.Engine, "", "SHOW port")
		if err == nil && len(rows) == 1 {
			out.Port, _ = strconv.Atoi(rows[0][0])
		}
		// No socket: Debian's pg_hba.conf only lets matching system
		// accounts in over it (peer), so the API connects over TCP.
		return out, nil
	}
	rows, err := s.query(ctx, p.Engine, "", "SELECT @@port, @@socket")
	if err == nil && len(rows) == 1 && len(rows[0]) == 2 {
		out.Port, _ = strconv.Atoi(rows[0][0])
		out.Socket = rows[0][1]
	}
	return out, nil
}

// AccessDrop removes the panel's account. Connections the API saved with
// it stop working, which is the point.
func (s *Service) AccessDrop(ctx context.Context, c rpc.Caller, p protocol.DatabasesAccessDropParams) (out protocol.DatabasesAccessDropResult, err error) {
	if err := validAccess(p.Engine, p.Mode); err != nil {
		return out, err
	}
	user := accountName(p.Mode)
	defer func() {
		s.record(audit.Event{Action: "databases.access", User: c.User, OK: err == nil,
			Detail: fmt.Sprintf("drop %s on %s", user, engineTitle(p.Engine))})
	}()
	if isNoSQL(p.Engine) {
		return s.nosqlDrop(ctx, p)
	}
	var lines []string
	if p.Engine == protocol.DatabaseAccessEnginePostgresql {
		rows, err := s.query(ctx, p.Engine, "", fmt.Sprintf("SELECT 1 FROM pg_roles WHERE rolname = '%s'", user))
		if err != nil {
			return out, err
		}
		if len(rows) == 0 {
			return out, nil
		}
		dbs, err := s.pgDatabases(ctx)
		if err != nil {
			return out, err
		}
		lines = pgDropScript(user, dbs)
	} else {
		rows, err := s.query(ctx, p.Engine, "", fmt.Sprintf("SELECT COUNT(*) FROM mysql.user WHERE User = '%s'", user))
		if err != nil {
			return out, err
		}
		if len(rows) == 0 || rows[0][0] == "0" {
			return out, nil
		}
		lines = mysqlDropScript(user)
	}
	if err := s.Apply(ctx, p.Engine, strings.Join(lines, "\n")+"\n"); err != nil {
		return out, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%s couldn't remove the account: %s", engineTitle(p.Engine), lastLine(err.Error()))
	}
	return protocol.DatabasesAccessDropResult{Dropped: true}, nil
}

// scrub takes a password out of a message, in case a server ever echoes
// the statement that failed.
func scrub(msg, password string) string {
	if password == "" {
		return msg
	}
	return strings.ReplaceAll(msg, password, maskedPassword)
}

func randomPassword() (string, error) {
	b := make([]byte, passwordLength)
	max := big.NewInt(int64(len(passwordChars)))
	for i := range b {
		n, err := rand.Int(rand.Reader, max)
		if err != nil {
			return "", errors.New("no randomness for the password")
		}
		b[i] = passwordChars[n.Int64()]
	}
	return string(b), nil
}
