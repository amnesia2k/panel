package recipes

import (
	"context"
	"crypto/hmac"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha1" // #nosec G505 -- MariaDB's mysql_native_password format is SHA-1 by definition.
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"io"
	"strings"
)

// databaseEngine is what a *.database step needs to know about a server.
type databaseEngine struct {
	Engine  string // DatabaseHas's engine name
	Title   string
	Package string // installed by the engine's own recipe
	Recipe  string
}

var databaseEngines = map[StepKind]databaseEngine{
	StepPostgresDatabase: {Engine: "postgres", Title: "PostgreSQL", Package: "postgresql", Recipe: "PostgreSQL"},
	StepMariaDBDatabase:  {Engine: "mariadb", Title: "MariaDB", Package: "mariadb-server", Recipe: "MariaDB"},
}

func (pl *planner) database(s Step) error {
	eng := databaseEngines[s.Kind]
	installed, err := pl.packages()
	if err != nil {
		return err
	}
	present := installed[eng.Package]
	if s.Kind == StepPostgresDatabase {
		present = hasPostgres(installed)
	}
	if !present {
		return &BlockedError{Reason: eng.Title + " isn't installed. Apply " + eng.Recipe + " first."}
	}
	db := pl.values[refName(s.Database)].(string)
	user := pl.values[refName(s.User)].(string)
	hasDB, err := pl.probe.DatabaseHas(pl.ctx, eng.Engine, "database", db)
	if err != nil {
		return err
	}
	hasUser, err := pl.probe.DatabaseHas(pl.ctx, eng.Engine, "user", user)
	if err != nil {
		return err
	}
	if hasDB {
		pl.unchanged("The database " + db + " exists")
	}
	if hasUser {
		// Its password is never changed: apps may already use it.
		pl.unchanged("The account " + user + " exists; its password is left as it is")
	}
	if hasDB && hasUser {
		return nil
	}
	c := Change{Kind: s.Kind, Database: db, User: user, NewDatabase: !hasDB, NewUser: !hasUser}
	switch {
	case !hasDB && !hasUser:
		c.Summary = fmt.Sprintf("Create the %s database %s and the account %s that owns it, with the password you entered", eng.Title, db, user)
	case !hasDB:
		c.Summary = fmt.Sprintf("Create the %s database %s, owned by %s", eng.Title, db, user)
	default:
		c.Summary = fmt.Sprintf("Create the %s account %s with the password you entered, with full rights on %s", eng.Title, user, db)
	}
	if !hasUser {
		password := pl.values[refName(s.Password)].(string)
		field := refName(s.Password)
		if password == "" {
			return InputErrors{{Field: field, Message: "Enter a password for the new account"}}
		}
		// Both servers hash what the client sends after their own
		// normalisation; plain ASCII hashes the same everywhere.
		for _, r := range password {
			if r < ' ' || r > '~' {
				return InputErrors{{Field: field, Message: "Use letters, digits and ASCII symbols only"}}
			}
		}
		c.Secret = password
	}
	pl.change(c)
	return nil
}

// The SQL never holds the password itself, only the hash the server
// stores, so a failing statement echoed in an error can't leak it.
func postgresSQL(c Change) (string, error) {
	var b strings.Builder
	if c.NewUser {
		verifier, err := scramSHA256(c.Secret)
		if err != nil {
			return "", err
		}
		fmt.Fprintf(&b, "CREATE ROLE \"%s\" LOGIN PASSWORD '%s';\n", c.User, verifier)
	}
	if c.NewDatabase {
		fmt.Fprintf(&b, "CREATE DATABASE \"%s\" OWNER \"%s\";\n", c.Database, c.User)
	} else {
		fmt.Fprintf(&b, "GRANT ALL PRIVILEGES ON DATABASE \"%s\" TO \"%s\";\n", c.Database, c.User)
	}
	return b.String(), nil
}

func mariadbSQL(c Change) string {
	var b strings.Builder
	if c.NewDatabase {
		fmt.Fprintf(&b, "CREATE DATABASE `%s` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;\n", c.Database)
	}
	if c.NewUser {
		fmt.Fprintf(&b, "CREATE USER '%s'@'localhost' IDENTIFIED BY PASSWORD '%s';\n", c.User, mysqlNativeHash(c.Secret))
	}
	fmt.Fprintf(&b, "GRANT ALL PRIVILEGES ON `%s`.* TO '%s'@'localhost';\n", c.Database, c.User)
	return b.String()
}

// Databases and accounts aren't dropped by undo: by the time someone
// undoes, an app may have written data there.
const keepDatabaseUndo = "The database and its account stay: they may hold data now. Drop them yourself if you don't need them."

func (a *Applier) applyDatabase(ctx context.Context, c Change, out io.Writer) (Undo, error) {
	undo := Undo{Kind: undoNone, Summary: keepDatabaseUndo}
	if !identifierPattern.MatchString(c.Database) || !identifierPattern.MatchString(c.User) {
		return Undo{}, fmt.Errorf("bad database or account name")
	}
	if c.Kind == StepPostgresDatabase {
		sql, err := postgresSQL(c)
		if err != nil {
			return Undo{}, err
		}
		return undo, a.Exec.RunAs(ctx, "postgres", []string{psqlBin, "-X", "-q", "-v", "ON_ERROR_STOP=1", "-d", "postgres"}, []byte(sql), out)
	}
	if c.Kind == StepMySQLDatabase {
		return undo, a.runScrubbed(ctx, []string{mysqlBin}, mysqlSQL(c), []string{c.Secret}, out)
	}
	return undo, a.Exec.RunInput(ctx, []string{mariadbBin}, []byte(mariadbSQL(c)), out)
}

// scramIterations is PostgreSQL's default (scram_iterations, 4096).
const scramIterations = 4096

// scramSHA256 makes the verifier PostgreSQL stores for a password (RFC
// 5802/7677, the format of pg_authid.rolpassword).
func scramSHA256(password string) (string, error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	salted, err := pbkdf2.Key(sha256.New, password, salt, scramIterations, sha256.Size)
	if err != nil {
		return "", err
	}
	clientKey := hmacSHA256(salted, "Client Key")
	storedKey := sha256.Sum256(clientKey)
	serverKey := hmacSHA256(salted, "Server Key")
	enc := base64.StdEncoding.EncodeToString
	return fmt.Sprintf("SCRAM-SHA-256$%d:%s$%s:%s", scramIterations, enc(salt), enc(storedKey[:]), enc(serverKey)), nil
}

func hmacSHA256(key []byte, msg string) []byte {
	m := hmac.New(sha256.New, key)
	m.Write([]byte(msg))
	return m.Sum(nil)
}

// mysqlNativeHash is "*" + upper hex of SHA1(SHA1(password)), the
// mysql_native_password format MariaDB stores.
func mysqlNativeHash(password string) string {
	first := sha1.Sum([]byte(password)) // #nosec G401 -- see the import.
	second := sha1.Sum(first[:])        // #nosec G401
	return "*" + strings.ToUpper(hex.EncodeToString(second[:]))
}

// ScramSHA256 is scramSHA256 for the databases ops, which create the
// panel's own access account with the same never-the-password SQL.
func ScramSHA256(password string) (string, error) { return scramSHA256(password) }

// MySQLNativeHash is mysqlNativeHash for the databases ops.
func MySQLNativeHash(password string) string { return mysqlNativeHash(password) }
