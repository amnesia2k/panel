import { Command, GuideHeading, HelpGuide, Note, PlatformTabs, Step, Steps, Warning } from "@/components/help/help-guide";
import { openTerminal } from "@/components/help/platform";
import { type GuideContext, valueOr } from "./guide-context";

interface Engine {
  name: string;
  port: number;
  scheme: string;
  /** Connect as the account, from the server. */
  connect: (user: string, db: string) => string;
  /** Admin shell, from the server. */
  admin: string;
  resetPassword: (user: string) => string;
  backup: (user: string, db: string) => string;
}

const POSTGRES: Engine = {
  name: "PostgreSQL",
  port: 5432,
  scheme: "postgresql",
  connect: (user, db) => `psql -h 127.0.0.1 -U ${user} -d ${db}`,
  admin: "sudo -u postgres psql",
  resetPassword: (user) => `sudo -u postgres psql -c "ALTER USER ${user} PASSWORD 'new password here'"`,
  backup: (user, db) => `pg_dump -h 127.0.0.1 -U ${user} ${db} > ${db}-$(date +%F).sql`,
};

const MARIADB: Engine = {
  name: "MariaDB",
  port: 3306,
  scheme: "mysql",
  connect: (user, db) => `mariadb -u ${user} -p ${db}`,
  admin: "sudo mariadb",
  resetPassword: (user) => `sudo mariadb -e "ALTER USER '${user}'@'localhost' IDENTIFIED BY 'new password here'"`,
  backup: (user, db) => `mariadb-dump -u ${user} -p ${db} > ${db}-$(date +%F).sql`,
};

const MYSQL: Engine = {
  name: "MySQL",
  port: 3306,
  scheme: "mysql",
  connect: (user, db) => `mysql -u ${user} -p ${db}`,
  admin: "sudo mysql",
  resetPassword: (user) => `sudo mysql -e "ALTER USER '${user}'@'localhost' IDENTIFIED BY 'new password here'"`,
  backup: (user, db) => `mysqldump -u ${user} -p --no-tablespaces ${db} > ${db}-$(date +%F).sql`,
};

function ServerGuide({ engine, next, versions }: { engine: Engine; next: string; versions?: boolean }) {
  return (
    <HelpGuide title={"Need help? What you get, and what to do next"}>
      {versions && (
        <Note>
          Keep <code>distribution</code> unless an app needs a particular major version. A number adds PostgreSQL's own repository
          (apt.postgresql.org, its key built into the panel) and installs that version; on a server that already has one, the new
          one listens on port 5433.
        </Note>
      )}
      <p>
        The {engine.name} server, started now and at every boot. It only accepts connections from
        this server itself (port {engine.port} on 127.0.0.1), which is what you want: your apps run here, and the database
        is not reachable from the internet.
      </p>
      <Steps>
        <Step title={`Next, make a database and an account for each app with the “${next}” recipe. Don't let apps use the admin account.`} />
        <Step title="To look inside as the database admin, from an SSH session on the server:">
          <Command text={engine.admin} />
          <Note>Type <code>\q</code> (PostgreSQL) or <code>exit</code> (MariaDB, MySQL) to leave.</Note>
        </Step>
      </Steps>
      <Warning>
        Don't open port {engine.port} in the firewall to reach the database from your computer. Use an SSH tunnel instead:
        the per-app database recipe's guide shows how.
      </Warning>
    </HelpGuide>
  );
}

export function PostgresqlGuide() {
  return <ServerGuide engine={POSTGRES} next="PostgreSQL database" versions />;
}

export function MariadbGuide() {
  return <ServerGuide engine={MARIADB} next="MariaDB database" />;
}

export function MysqlGuide() {
  return <ServerGuide engine={MYSQL} next="MySQL database" />;
}

function DatabaseGuide({ engine, host, me, values }: GuideContext & { engine: Engine }) {
  const db = valueOr(values, "database", "my_app");
  const user = valueOr(values, "user", "my_app");
  const url = `${engine.scheme}://${user}:YOUR_PASSWORD@localhost:${engine.port}/${db}`;
  return (
    <HelpGuide title="Need help? Connecting your app, your computer, and backups">
      <Warning>
        Save the password in a password manager before you apply. The panel doesn't keep it, so it can't show it again (a
        new one can be set, see below).
      </Warning>
      <GuideHeading>1. Connect your app</GuideHeading>
      <p>
        Most frameworks (Prisma, Django, Laravel, Rails, Drizzle, TypeORM) read one connection string. Put it in the app's
        .env file:
      </p>
      <Command text={`DATABASE_URL=${url}`} />
      <Note>
        If the password has symbols such as @ : / ? # or %, they must be URL-encoded in this string (@ becomes %40). Or
        give the app separate host, port, user, password and database settings: host <code>localhost</code>, port{" "}
        {engine.port}.
      </Note>
      <GuideHeading>2. Check the account from the server</GuideHeading>
      <Command text={engine.connect(user, db)} />
      <Note>It asks for the account's password and opens a prompt. Type <code>SELECT 1;</code> to test.</Note>
      <GuideHeading>3. Look at the data from your computer (TablePlus, DBeaver, pgAdmin…)</GuideHeading>
      <p>The database only listens on the server, so go through SSH. This sends a port on your computer to it:</p>
      <PlatformTabs>
        {(platform) => (
          <Steps>
            <Step title={`${openTerminal(platform)} Then run, and leave the window open:`}>
              <Command text={`ssh -N -L ${engine.port + 1}:127.0.0.1:${engine.port} ${me}@${host}`} />
              <Note>It looks like it hangs: that's the tunnel running. Ctrl+C closes it.</Note>
            </Step>
            <Step
              title={`In your database app, connect to host 127.0.0.1, port ${engine.port + 1}, user ${user}, database ${db}, with the password.`}
            />
          </Steps>
        )}
      </PlatformTabs>
      <GuideHeading>Backups</GuideHeading>
      <Command label="Dump the database to a file in the current folder:" text={engine.backup(user, db)} />
      <Note>Copy dumps off the server (scp, rsync, or your provider's backups): a backup on the same disk dies with it.</Note>
      <GuideHeading>Forgot the password?</GuideHeading>
      <Command text={engine.resetPassword(user)} />
      <Note>Then update DATABASE_URL in the app and restart it. Applying this recipe again never changes an existing account's password.</Note>
    </HelpGuide>
  );
}

export function PostgresDatabaseGuide(context: GuideContext) {
  return <DatabaseGuide engine={POSTGRES} {...context} />;
}

export function MariadbDatabaseGuide(context: GuideContext) {
  return <DatabaseGuide engine={MARIADB} {...context} />;
}

export function MysqlDatabaseGuide(context: GuideContext) {
  return <DatabaseGuide engine={MYSQL} {...context} />;
}

export function RedisGuide() {
  return (
    <HelpGuide title="Need help? Connecting your app">
      <p>Redis runs at boot and listens on 127.0.0.1 port 6379, so only apps on this server can reach it.</p>
      <Command label="Check it from the server (it answers PONG):" text="redis-cli ping" />
      <Command label="The connection string for your app's .env:" text="REDIS_URL=redis://127.0.0.1:6379" />
      <Note>
        Several apps can share one Redis with different database numbers: <code>redis://127.0.0.1:6379/1</code>,{" "}
        <code>/2</code> and so on (0 to 15).
      </Note>
      <Warning>
        Never open port 6379 in the firewall. Redis has no password by default and is one of the most attacked services on
        the internet.
      </Warning>
    </HelpGuide>
  );
}
