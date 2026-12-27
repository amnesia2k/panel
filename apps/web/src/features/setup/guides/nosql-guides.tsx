import { Command, GuideHeading, HelpGuide, Note, PlatformTabs, Step, Steps, Warning } from "@/components/help/help-guide";
import { openTerminal } from "@/components/help/platform";
import { type GuideContext, valueOr } from "./guide-context";

/** An SSH tunnel from the person's computer to a port that only listens on the server. */
function Tunnel({ port, me, host, app }: { port: number; me: string; host: string; app: string }) {
  return (
    <PlatformTabs>
      {(platform) => (
        <Steps>
          <Step title={`${openTerminal(platform)} Then run, and leave the window open:`}>
            <Command text={`ssh -N -L ${port + 1}:127.0.0.1:${port} ${me}@${host}`} />
            <Note>It looks like it hangs: that's the tunnel running. Ctrl+C closes it.</Note>
          </Step>
          <Step title={`In ${app}, connect to host 127.0.0.1, port ${port + 1}.`} />
        </Steps>
      )}
    </PlatformTabs>
  );
}

export function MongodbGuide({ host, me, values }: GuideContext) {
  const admin = valueOr(values, "admin_user", "admin");
  return (
    <HelpGuide title="Need help? What you get, and what to do next">
      <Warning>
        Save the admin password in a password manager before you apply. The panel doesn't keep it, and you need it to give
        each app its own account.
      </Warning>
      <p>
        MongoDB 9.0 Community from MongoDB's own repository, started now and at every boot. It listens on 127.0.0.1 port
        27017 only, and asks for a login: the panel turns logins on right after creating the admin account <code>{admin}</code>.
      </p>
      <Note>
        MongoDB publishes packages for Ubuntu 22.04 and 24.04 (Intel/AMD and ARM) and Debian 12 and 13 (Intel/AMD only).
        Elsewhere the recipe says so and changes nothing.
      </Note>
      <Steps>
        <Step title="Next, give each app its own account with the “MongoDB database” recipe. Don't let apps use the admin account." />
        <Step title="To look inside as the admin, from an SSH session on the server (it asks for the password):">
          <Command text={`mongosh -u ${admin} --authenticationDatabase admin`} />
          <Note>Type <code>exit</code> to leave.</Note>
        </Step>
      </Steps>
      <GuideHeading>From your computer (MongoDB Compass, Studio 3T…)</GuideHeading>
      <Tunnel port={27017} me={me} host={host} app="your app" />
      <Warning>Don't open port 27017 in the firewall: MongoDB servers on the internet are scanned for all day.</Warning>
    </HelpGuide>
  );
}

export function MongodbDatabaseGuide({ host, me, values }: GuideContext) {
  const db = valueOr(values, "database", "my_app");
  const user = valueOr(values, "user", "my_app");
  return (
    <HelpGuide title="Need help? Connecting your app, your computer, and backups">
      <Warning>
        Save the account's password before you apply: the panel doesn't keep it. The admin password is only used to create
        the account.
      </Warning>
      <GuideHeading>1. Connect your app</GuideHeading>
      <Command text={`MONGODB_URI=mongodb://${user}:YOUR_PASSWORD@127.0.0.1:27017/${db}`} />
      <Note>
        Symbols such as @ : / ? # or % in the password must be URL-encoded in this string (@ becomes %40). The database
        appears when the app first writes to it.
      </Note>
      <GuideHeading>2. Check the account from the server</GuideHeading>
      <Command text={`mongosh "mongodb://${user}@127.0.0.1:27017/${db}"`} />
      <Note>It asks for the password. Type <code>db.runCommand({"{ ping: 1 }"})</code> to test.</Note>
      <GuideHeading>3. Look at the data from your computer</GuideHeading>
      <Tunnel port={27017} me={me} host={host} app="MongoDB Compass or your database app" />
      <GuideHeading>Backups</GuideHeading>
      <Command label="Dump the database into a file in the current folder:" text={`mongodump --uri "mongodb://${user}@127.0.0.1:27017/${db}" --archive=${db}-$(date +%F).archive`} />
      <Note>Copy dumps off the server: a backup on the same disk dies with it.</Note>
      <GuideHeading>Forgot the password?</GuideHeading>
      <Command text={`mongosh -u ADMIN --authenticationDatabase admin --eval 'db.getSiblingDB("${db}").changeUserPassword("${user}", passwordPrompt())'`} />
      <Note>Then update the app's MONGODB_URI and restart it. Applying this recipe again never changes an existing account.</Note>
    </HelpGuide>
  );
}

export function ValkeyGuide() {
  return (
    <HelpGuide title="Need help? Connecting your app">
      <p>
        Valkey is the open-source fork of Redis: apps and libraries for Redis work with it unchanged. It runs at boot and
        listens on 127.0.0.1 port 6379, so only apps on this server can reach it.
      </p>
      <Note>
        It's packaged from Debian 13 and Ubuntu 24.04. It can't run next to Redis (same port); on older releases, use Redis.
      </Note>
      <Command label="Check it from the server (it answers PONG):" text="valkey-cli ping" />
      <Command label="The connection string for your app's .env:" text="REDIS_URL=redis://127.0.0.1:6379" />
      <Note>Give each app its own account and password with the “Redis account” recipe.</Note>
      <Warning>Never open port 6379 in the firewall. Like Redis, Valkey has no password by default.</Warning>
    </HelpGuide>
  );
}

export function RedisUserGuide({ values }: GuideContext) {
  const user = valueOr(values, "user", "my_app");
  const own = values.own_keys !== false;
  return (
    <HelpGuide title="Need help? What the account can do, and connecting your app">
      <Warning>Save the password before you apply: the panel doesn't keep it.</Warning>
      <p>
        An account on this server's Redis (or Valkey) with its own password. It can't run admin or dangerous commands
        (CONFIG, ACL, FLUSHALL, FLUSHDB, KEYS, DEBUG, SHUTDOWN…){own ? <>, and only reaches keys starting with <code>{user}:</code></> : null}.
        The account is saved in Redis's own settings, so it survives restarts.
      </p>
      <Command label="The connection string for your app's .env:" text={`REDIS_URL=redis://${user}:YOUR_PASSWORD@127.0.0.1:6379`} />
      {own ? (
        <Note>
          Set your library's key prefix to <code>{user}:</code> (ioredis <code>keyPrefix</code>, BullMQ <code>prefix</code>,
          Laravel <code>REDIS_PREFIX</code>, Django <code>KEY_PREFIX</code>). Without it, every command is refused with NOPERM.
        </Note>
      ) : null}
      <Command label="Check it from the server (it asks for the password, then answers PONG):" text={`redis-cli --user ${user} --askpass ping`} />
      <Note>
        On a server where Redis already asks for a password, the panel can't add accounts; the recipe says so. Accounts
        already there are never changed.
      </Note>
    </HelpGuide>
  );
}

export function MemcachedGuide({ values }: GuideContext) {
  const memory = typeof values.memory === "number" ? values.memory : 64;
  return (
    <HelpGuide title="Need help? Connecting your app">
      <p>
        Memcached keeps up to {memory} MB of cached data in memory and listens on 127.0.0.1 port 11211, so only apps on this
        server can reach it. When it's full it forgets the least used entries, and a restart empties it: keep nothing there
        you can't rebuild.
      </p>
      <Command label="The address for your app (Django, Laravel, Rails…):" text="MEMCACHED_SERVERS=127.0.0.1:11211" />
      <Command label="Check it from the server:" text="echo stats | nc -q1 127.0.0.1 11211 | head -5" />
      <Note>
        The memory size is set in a small file the panel adds (/etc/systemd/system/memcached.service.d/panel.conf);
        /etc/memcached.conf stays the package's. Apply again with another size to change it.
      </Note>
      <Warning>Memcached has no password. Never open port 11211 in the firewall.</Warning>
    </HelpGuide>
  );
}

export function SqliteGuide() {
  return (
    <HelpGuide title="Need help? Opening and backing up a SQLite file">
      <p>
        SQLite keeps a whole database in one file that your app opens itself, so there's no server to start. This installs
        the <code>sqlite3</code> tool to look inside such files and back them up.
      </p>
      <Command label="Open a database read-only (type .tables, then .quit):" text="sqlite3 -readonly /var/www/my-app/data.db" />
      <Command label="Make a consistent copy, even while the app writes:" text={'sqlite3 /var/www/my-app/data.db ".backup /var/www/my-app/data-$(date +%F).db"'} />
      <Warning>
        Don't copy a database file with cp while the app runs: the copy can be half-written. Use .backup, and run commands
        as the account that owns the file (sudo -u that-account), so the file's owner doesn't change.
      </Warning>
      <Note>Panel's Databases page also opens SQLite files it finds in app folders.</Note>
    </HelpGuide>
  );
}
