import { Command, GuideHeading, HelpGuide, Note, Step, Steps, Warning } from "@/components/help/help-guide";

/** The Databases list: what is shown and the two ways in. */
export function DatabasesGuide() {
  return (
    <HelpGuide title="Need help? Databases">
      <p>
        Browse and query PostgreSQL, MySQL, MariaDB, SQLite and ClickHouse, plus Redis, Valkey, Memcached, MongoDB, CouchDB,
        Elasticsearch, OpenSearch and InfluxDB 2, on this server or anywhere the server can reach. Every connection opens <strong>read-only</strong> unless you say otherwise.
      </p>
      <p>
        SQL Server, Oracle, Cassandra/ScyllaDB and Neo4j work too: their driver is downloaded the first time an admin opens one
        (a few MB, checked against the release signature).
      </p>
      <GuideHeading>Two ways in</GuideHeading>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          <strong>Found on this server</strong>: databases the panel spotted running here (or SQLite files in your apps&apos;
          folders). Use <em>Let the panel log in</em> to have it make its own database account, or open a SQLite file directly.
          For an engine installed on this server, <em>New database</em> (<em>New account</em> on Redis and Valkey) makes a
          database and an account for one app, with a preview of exactly what runs first.
        </li>
        <li>
          <strong>Add connection</strong>: type the host, user and password, or paste the connection string your app already
          uses (for example <code>postgres://app:secret@db.example.com:5432/shop</code>).
        </li>
      </ul>
      <Note>
        Passwords are stored encrypted on this server and are never shown again, not even to admins. Viewers can browse but never
        change anything.
      </Note>
    </HelpGuide>
  );
}

/** The add/edit connection dialog. */
export function ConnectionGuide() {
  return (
    <HelpGuide title="Need help? Adding a connection">
      <Steps>
        <Step title="Pick the engine and where it is">
          A database on this server is usually <code>127.0.0.1</code> (PostgreSQL port 5432, MySQL/MariaDB 3306, Redis/Valkey
          6379, MongoDB 27017, Memcached 11211, ClickHouse 8123, Elasticsearch/OpenSearch 9200, CouchDB 5984, InfluxDB 8086,
          SQL Server 1433, Oracle 1521, Cassandra 9042, Neo4j 7687), or a socket such as{" "}
          <code>/run/mysqld/mysqld.sock</code>. For Oracle, the database is the service name (<code>FREEPDB1</code>,{" "}
          <code>ORCLPDB1</code>); for Cassandra, the keyspace.
        </Step>
        <Step title="Or paste a connection string">
          Your app&apos;s <code>DATABASE_URL</code> (or <code>REDIS_URL</code>, <code>MONGODB_URI</code>) works as is. The
          password in it is stored encrypted; the string itself is not kept. A <code>mongodb+srv://</code> string needs the
          standard <code>mongodb://host1,host2/…</code> form instead; Atlas shows it under &quot;standard connection string&quot;.
          ClickHouse, Elasticsearch, OpenSearch, CouchDB and InfluxDB take their <code>http://</code> or <code>https://</code>{" "}
          address: pick the engine first, then paste it.
        </Step>
        <Step title="Test, then save">Test tries to log in and shows the server&apos;s version, or why it failed.</Step>
      </Steps>
      <p>
        Compatible engines connect with the protocol they speak: CockroachDB, YugabyteDB and TimescaleDB as PostgreSQL, TiDB as
        MySQL, Dragonfly and KeyDB as Redis, FerretDB as MongoDB. The panel spots which one answered and hides what it
        doesn&apos;t support, saying why.
      </p>
      <GuideHeading>Read-only or read-write</GuideHeading>
      <p>
        Read-only is enforced by the database itself (a read-only transaction), so a stray <code>DELETE</code> fails instead of
        running. Read-write lets admins change data, after typing their password again; viewers stay read-only either way.
      </p>
      <GuideHeading>Encryption (TLS)</GuideHeading>
      <p>
        <strong>Verify</strong> checks the server&apos;s certificate (paste its CA if it is self-signed). <strong>Require</strong>{" "}
        encrypts without checking. <strong>Off</strong> only makes sense on this server or a private network.
      </p>
      <Warning>
        Private addresses (10.x, 192.168.x, other machines on your network) are refused unless you tick <em>Allow private
        address</em>: it stops a connection being used to probe your network. Cloud metadata addresses are always refused.
      </Warning>
    </HelpGuide>
  );
}

/** The SSH tunnel part of the connection dialog: a key for the jump host, and checking its fingerprint. */
export function TunnelGuide() {
  return (
    <HelpGuide title="Need help? Connecting through a jump host">
      <p>
        Use this when the database only accepts connections from another machine (a bastion or the app server). The panel logs
        in to that machine over SSH with a key and reaches the database from there. Fill in the database host above as{" "}
        <em>that machine</em> sees it, such as <code>127.0.0.1</code> or <code>db.internal</code>.
      </p>
      <Steps>
        <Step title="Make a key just for the panel (on any computer)">
          <Command text={'ssh-keygen -t ed25519 -f panel_tunnel -N "" -C panel-tunnel'} />
          Paste the contents of <code>panel_tunnel</code> (the private key) here. It is stored encrypted and never shown again.
        </Step>
        <Step title="Let the key in on the jump host">
          Add the one line in <code>panel_tunnel.pub</code> to the account&apos;s <code>~/.ssh/authorized_keys</code>:
          <Command text="cat panel_tunnel.pub >> ~/.ssh/authorized_keys" />
          To allow only this database, start the line with{" "}
          <code>restrict,port-forwarding,permitopen=&quot;10.0.0.5:5432&quot; </code>
          using the database&apos;s address, not its name: the panel looks the name up there (<code>getent hosts</code>) and
          forwards to the address it checked.
        </Step>
        <Step title="Test, then check the fingerprint">
          Test shows the jump host&apos;s key fingerprint. On the jump host, compare it with:
          <Command text="ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub" />
          Tick <em>It matches</em> only if it is the same. The panel pins it and refuses to connect if it ever changes.
        </Step>
      </Steps>
      <Warning>
        A changed fingerprint means the jump host was reinstalled, or something is pretending to be it. Find out which before you
        clear the tunnel and set it up again.
      </Warning>
      <Note>
        The database address is checked on the jump host&apos;s side: cloud metadata addresses are always refused there, while its
        private and loopback addresses are allowed (that is what a jump host is for).
      </Note>
    </HelpGuide>
  );
}

/** "Let the panel log in": the account it creates on this server's engine. */
export function AccessGuide() {
  return (
    <HelpGuide title="Need help? The panel's database account">
      <p>
        The panel connects to the database as the server&apos;s admin (<code>postgres</code> or <code>root</code>) just long
        enough to create its own account, then uses only that account. You see the exact statements before anything runs.
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          <strong>Read</strong> can only <code>SELECT</code>. <strong>Read and write</strong> can also insert, update and delete,
          but not drop databases or manage users.
        </li>
        <li>The password is random, stored encrypted here, and never shown.</li>
        <li>
          Access covers the databases that exist right now. After you create a new database, use <em>Re-create access</em>; it
          resets the panel&apos;s password and grants again.
        </li>
      </ul>
      <Note>Removing access drops the panel&apos;s account and its saved connection; your data is untouched.</Note>
      <GuideHeading>Redis, Valkey and MongoDB</GuideHeading>
      <p>
        The panel makes an ACL user on Redis/Valkey (read: <code>+@read</code>; write adds <code>+@write</code>, never admin
        commands) or a MongoDB user with <code>readAnyDatabase</code> / <code>readWriteAnyDatabase</code>. When the server
        asks for a login (MongoDB installed by the panel has authorization on; Redis with <code>requirepass</code>), the dialog
        asks for the administrator&apos;s user and password. The panel uses them once, to create its own account, and keeps
        nothing: it never reads a database&apos;s own password files either.
      </p>
      <Note>
        MongoDB&apos;s administrator is the user you made when you turned authorization on (often <code>admin</code>, in the{" "}
        <code>admin</code> database). For Redis, leave the user empty to log in as the default user with the{" "}
        <code>requirepass</code> password.
      </Note>
      <GuideHeading>Doing it yourself over SSH (PostgreSQL)</GuideHeading>
      <Command text={"sudo -u postgres psql -c \"CREATE ROLE panel_reader LOGIN PASSWORD 'choose-one'\""} />
      <Command text={"sudo -u postgres psql -d DBNAME -c \"GRANT pg_read_all_data TO panel_reader\""} />
    </HelpGuide>
  );
}

/** A connection's page: Browse and Query, plus reaching it from a desktop client. */
export function DatabaseGuide({ engine }: { engine?: string }) {
  return (
    <HelpGuide title="Need help? Browsing and querying">
      {engine === "clickhouse" ? <ClickhouseNotes /> : null}
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          <strong>Browse</strong>: pick a table on the left to see its rows (500 per page) or its columns, indexes and the
          statement that creates it. Click a column to sort; add filters to narrow it down.
        </li>
        <li>
          <strong>Query</strong>: write SQL and press <kbd>Ctrl</kbd>+<kbd>Enter</kbd>. One statement at a time. Long values are
          cut at 64 KB on screen; Export gives the full value (up to 100 MB).
        </li>
        <li>A statement stops after the connection&apos;s time limit (30 s unless changed). Cancel stops it sooner.</li>
      </ul>
      <GuideHeading>Changing data</GuideHeading>
      <p>
        On a <strong>read-write</strong> connection, admins can double-click a cell to change it, add a row with <em>New row</em>,
        or tick rows and <em>Delete</em> them. Rows are picked by their primary key, so a table without one can only be changed
        from the Query tab. Each change shows the exact statement first and asks for your password.
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          Each change runs in a transaction: if it would touch more rows than you picked (a trigger, a key that isn&apos;t
          unique), it is rolled back and nothing changes.
        </li>
        <li>
          In the Query tab, <code>DROP</code>, <code>TRUNCATE</code>, and <code>DELETE</code> or <code>UPDATE</code> without a{" "}
          <code>WHERE</code> ask you to type the database&apos;s name first.
        </li>
        <li>Every change is written to Settings › Audit log: who, where, the statement (values hidden) and how many rows.</li>
      </ul>
      <Warning>
        There is no undo once a change is saved. Before a big change, use <em>Download dump</em> (this server&apos;s databases)
        to keep a copy you can restore.
      </Warning>
      <GuideHeading>Dumps: keeping a copy</GuideHeading>
      <p>
        <em>Download dump</em> saves the whole database as a <code>.sql.gz</code> file (SQLite needs the <code>sqlite3</code>{" "}
        tool installed). It asks for your password, since the file holds every row. To restore it later over SSH:
      </p>
      <Command text="gunzip -c shop-2026-12-27.sql.gz | sudo -u postgres psql -d shop" />
      <Command text="gunzip -c shop-2026-12-27.sql.gz | sudo mariadb" />
      <Note>Restoring into a database that already has the tables fails part way; restore into a new, empty database first and check it.</Note>
      <GuideHeading>Using a desktop client instead (SSH tunnel)</GuideHeading>
      <p>
        Keep the database closed to the internet and tunnel to it. On your computer, run this and leave it open, then connect your
        client (DBeaver, TablePlus, pgAdmin) to <code>127.0.0.1:5432</code>:
      </p>
      <Command text="ssh -N -L 5432:127.0.0.1:5432 you@your-server" />
      <p>MySQL or MariaDB:</p>
      <Command text="ssh -N -L 3306:127.0.0.1:3306 you@your-server" />
    </HelpGuide>
  );
}

/** The SSH tunnel command for reaching a port on this server from a desktop. */
function TunnelCommand({ port }: { port: number }) {
  return <Command text={`ssh -N -L ${port}:127.0.0.1:${port} you@your-server`} />;
}

/** A key-value store's page: keys, values, the console, and connecting an app. */
export function KeyValueGuide({ engine, port }: { engine: string; port: number }) {
  const memcached = engine === "memcached";
  const where = port || (memcached ? 11211 : 6379);
  return (
    <HelpGuide title="Need help? Keys and the console">
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          <strong>Browse</strong> lists keys a page at a time with <code>SCAN</code>. Type a pattern such as{" "}
          <code>session:*</code> and pick a type to narrow it; <em>Load more</em> carries on where the last page stopped.
        </li>
        <li>
          <strong>Console</strong>: one command per line, run in order, stopping at the first error. Lines starting with{" "}
          <code>#</code> are skipped.
        </li>
        <li>
          <strong>TTL</strong> is how long a key has left before the server deletes it; &quot;never expires&quot; means no time
          limit was set.
        </li>
      </ul>
      <GuideHeading>Why SCAN and never KEYS</GuideHeading>
      <p>
        <code>KEYS *</code> walks every key in one go and blocks the server while it does, which can stall a busy production
        cache for seconds. <code>SCAN</code> looks at a few hundred keys per call, so your apps keep running. The console refuses{" "}
        <code>KEYS</code>, <code>MONITOR</code>, <code>SUBSCRIBE</code> and other commands that block or never end.
      </p>
      <GuideHeading>Why read-only</GuideHeading>
      <p>
        The console checks every command against the server&apos;s own command table and only runs ones marked read-only, so a
        mistyped <code>DEL</code> or <code>FLUSHALL</code> can&apos;t run. On a read-write connection, admins can tick{" "}
        <em>Allow changes</em> and confirm their password. <code>FLUSHDB</code> and <code>FLUSHALL</code> also ask you to type
        the connection&apos;s name.
      </p>
      <GuideHeading>Changing keys from Browse</GuideHeading>
      <p>
        Admins on a read-write connection get <em>New key</em>, <em>Edit value</em>, <em>Expiry</em>, <em>Rename</em> and{" "}
        <em>Delete</em> on a key, and can add, edit (double-click) and remove the items of a hash, list, set or sorted set.
        Each change shows the exact command first, then asks for your password, and is written to the audit log (Settings ›
        Audit log) with its values left out.
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          <em>Rename</em> uses <code>RENAMENX</code>: if a key already has the new name, nothing happens, so nothing is overwritten.
        </li>
        <li>Saving a value keeps the key&apos;s expiry unless you choose another one.</li>
        <li>Values that aren&apos;t text, or are too long to show whole, are changed from the console instead.</li>
      </ul>
      <Warning>
        A cache your apps write to can change under you: an edit here may be overwritten seconds later, and a deleted key can come
        back. There is no undo: on a store that matters, save a copy first{memcached ? "" : " (Download dump, below)"}.
      </Warning>
      {!memcached ? (
        <>
          <GuideHeading>Dumps: keeping a copy</GuideHeading>
          <p>
            <em>Download dump</em> (this server&apos;s Redis or Valkey) copies the whole dataset, every numbered database, as an
            RDB snapshot (<code>redis-cli --rdb</code>), gzipped. It reads without blocking your apps. It only works while the
            server lets local clients in without a password; otherwise run it yourself over SSH:
          </p>
          <Command text="redis-cli --user admin --askpass --rdb backup.rdb" />
          <p>
            To restore, stop the server, put the file in its data folder as <code>dump.rdb</code> (usually{" "}
            <code>/var/lib/redis</code>), then start it again:
          </p>
          <Command text="gunzip -c redis-2026-01-31-10-00-00.rdb.gz | sudo tee /var/lib/redis/dump.rdb > /dev/null" />
          <Warning>
            Restoring replaces everything in the server with the snapshot. If append-only mode is on (<code>appendonly yes</code>),
            Redis loads its AOF instead of the RDB file: turn it off for the restart, then on again.
          </Warning>
        </>
      ) : null}
      {memcached ? (
        <Note>
          Memcached can only list keys when its <code>lru_crawler</code> is on (the default since 1.5). Values are read with{" "}
          <code>get</code>; changes use <code>set key value [seconds]</code> and <code>delete key</code>, which is all Browse
          offers too. Memcached can&apos;t keep an expiry when a value is saved again, so choose one each time.
        </Note>
      ) : null}
      <GuideHeading>Connecting your app</GuideHeading>
      <p>An app on this server connects with:</p>
      <Command text={memcached ? `127.0.0.1:${where}` : `redis://USER:PASSWORD@127.0.0.1:${where}/0`} />
      <Warning>
        Keep {memcached ? "Memcached" : "Redis"} bound to <code>127.0.0.1</code> and closed in the firewall. An open cache
        port on the internet is one of the most common ways servers get broken into.
      </Warning>
      <GuideHeading>Using a desktop client (SSH tunnel)</GuideHeading>
      <p>
        Run this on your computer and leave it open, then point your client (RedisInsight, Another Redis Desktop Manager) at{" "}
        <code>127.0.0.1:{where}</code>:
      </p>
      <TunnelCommand port={where} />
    </HelpGuide>
  );
}

/** A document database's page: collections, filters, the query editor, connecting an app. */
export function DocumentDatabaseGuide({ port }: { port: number }) {
  const where = port || 27017;
  return (
    <HelpGuide title="Need help? Collections and queries">
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          <strong>Browse</strong>: pick a collection to see its documents, 100 at a time, as JSON or as a table.
        </li>
        <li>
          <strong>Filter, Sort, Projection</strong> take JSON with keys in double quotes, for example{" "}
          <code>{'{ "status": "active" }'}</code>, <code>{'{ "createdAt": -1 }'}</code> and <code>{'{ "name": 1 }'}</code>.
          Extended JSON such as <code>{'{ "_id": { "$oid": "…" } }'}</code> works too.
        </li>
        <li>
          <strong>Query</strong>: <code>find</code>, <code>aggregate</code> (a pipeline array) or <code>countDocuments</code>,
          stopped after the connection&apos;s time limit (<code>maxTimeMS</code>). <kbd>Ctrl</kbd>+<kbd>Enter</kbd> runs it.
        </li>
      </ul>
      <GuideHeading>Why read-only</GuideHeading>
      <p>
        Reads only run <code>find</code>, <code>aggregate</code> and <code>count</code>. A pipeline with <code>$out</code> or{" "}
        <code>$merge</code> writes into a collection, so it is refused unless the connection is read-write, you are an admin,
        you tick the box and confirm your password. <code>$out</code> replaces its target collection, so it also asks you to
        type the database&apos;s name. Both are written to the audit log.
      </p>
      <GuideHeading>Changing documents from Browse</GuideHeading>
      <p>
        Admins on a read-write connection get <em>New document</em>, <em>Edit</em> on each document (the whole document, as
        JSON) and <em>Delete</em> for the ticked ones. Each change shows the exact call first, then asks for your password, and
        goes to the audit log with its values left out.
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          Types are written as Extended JSON: <code>{'{"$oid": "…"}'}</code> for an id, <code>{'{"$date": "2026-01-31T10:00:00Z"}'}</code>{" "}
          for a date, <code>{'{"$numberLong": "…"}'}</code> for a 64-bit integer. A plain whole number is saved as a 32-bit one.
        </li>
        <li>A document&apos;s <code>_id</code> can&apos;t change: insert a copy with the new one, then delete the old.</li>
        <li>Views and time-series collections are read here only.</li>
      </ul>
      <GuideHeading>Dumps: keeping a copy</GuideHeading>
      <p>
        <em>Download dump</em> runs <code>mongodump --archive</code> on this server, gzipped. It only works while MongoDB lets
        local clients in without a login; with authorization on, run it yourself over SSH:
      </p>
      <Command text={"mongodump --archive --gzip -u admin --authenticationDatabase admin > backup.archive.gz"} />
      <p>Restore a dump from the panel with:</p>
      <Command text={"gunzip -c shop-2026-01-31-10-00-00.archive.gz | mongorestore --archive"} />
      <GuideHeading>Connecting your app</GuideHeading>
      <Command text={`mongodb://USER:PASSWORD@127.0.0.1:${where}/DBNAME?authSource=admin`} />
      <Warning>
        Keep MongoDB bound to <code>127.0.0.1</code> with authorization on. Servers left open without a password are wiped and
        held for ransom by bots within hours.
      </Warning>
      <GuideHeading>Using a desktop client (SSH tunnel)</GuideHeading>
      <p>
        Run this on your computer and leave it open, then connect MongoDB Compass to{" "}
        <code>mongodb://127.0.0.1:{where}/?directConnection=true</code>:
      </p>
      <TunnelCommand port={where} />
    </HelpGuide>
  );
}

/** What is different about ClickHouse on the relational screens. */
function ClickhouseNotes() {
  return (
    <>
      <GuideHeading>ClickHouse</GuideHeading>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          A read-only connection sends <code>readonly=2</code> with every query, so ClickHouse itself refuses{" "}
          <code>INSERT</code>, <code>ALTER</code> and <code>DROP</code>.
        </li>
        <li>
          A ClickHouse primary key is a sort order, not a unique key, so rows can&apos;t be picked one by one in Browse. Change
          data from the Query tab; <code>ALTER TABLE … DELETE</code> rewrites whole parts of the table in the background.
        </li>
        <li>
          <em>Explain</em> shows which parts and granules the indexes skip. Cancel sends <code>KILL QUERY</code> for the running
          query.
        </li>
      </ul>
    </>
  );
}

/** A search engine's page (Elasticsearch, OpenSearch): indices, the search box, the query DSL, changes. */
export function SearchGuide({ engine, port }: { engine: string; port: number }) {
  const where = port || 9200;
  const name = engine === "opensearch" ? "OpenSearch" : "Elasticsearch";
  return (
    <HelpGuide title="Need help? Indices and searches">
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          <strong>Browse</strong>: pick an index to see its documents, 100 at a time. The coloured dot is its health: green
          (all copies placed), yellow (a replica has nowhere to go, normal on one server) or red (some data can&apos;t be read).
        </li>
        <li>
          <strong>Search</strong> looks for words in every field: <code>&quot;blue shoes&quot; +red -sale</code> means the
          phrase, must have red, must not have sale. <em>Mapping</em> shows each field&apos;s type and the index settings. For a
          search on one field, use the Query tab.
        </li>
        <li>
          <strong>Query</strong> runs a query DSL body with <code>_search</code> on an index or a pattern such as{" "}
          <code>logs-*</code>; aggregations are shown as JSON. <kbd>Ctrl</kbd>+<kbd>Enter</kbd> runs it.
        </li>
      </ul>
      <GuideHeading>Why read-only</GuideHeading>
      <p>
        The panel only sends reads ({"_search"}, <code>_count</code>, <code>_mapping</code>), never a request you type, so
        nothing on the Query tab can change data. Changes are made from Browse, by admins on a read-write connection.
      </p>
      <GuideHeading>Changing documents</GuideHeading>
      <p>
        <em>New document</em>, <em>Edit</em> and <em>Delete</em> show the exact request first, ask for your password, and go to
        the audit log. An edit or delete carries the version you saw: if someone changed the document since, it is refused
        rather than overwritten. Indices themselves are never created or deleted here.
      </p>
      <Warning>
        Keep {name} bound to <code>127.0.0.1</code> with security on. An open search port is copied and wiped by bots within
        hours.
      </Warning>
      <GuideHeading>Checking it from the server</GuideHeading>
      <Command text={`curl -u elastic http://127.0.0.1:${where}/_cluster/health?pretty`} />
      <GuideHeading>Using a desktop client (SSH tunnel)</GuideHeading>
      <TunnelCommand port={where} />
    </HelpGuide>
  );
}

/** The prompt to install an engine's driver pack. */
export function DriverPackGuide() {
  return (
    <HelpGuide title="Need help? Database drivers">
      <p>
        SQL Server, Oracle, Cassandra/ScyllaDB and Neo4j need a driver the panel doesn&apos;t ship with, so the install stays small
        for the servers that never use them. Installing one downloads a few MB from this panel&apos;s own GitHub release.
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          It is checked against the release&apos;s signed checksum list with the key built into the panel, the same check as an
          update. A download that doesn&apos;t match is refused and nothing is kept.
        </li>
        <li>
          Drivers are plain JavaScript: nothing is compiled on your server and no install script runs. They are kept in{" "}
          <code>/var/lib/panel/driver-packs</code>.
        </li>
        <li>After a panel update the driver is downloaded again for the new version the first time it is needed.</li>
      </ul>
      <Note>
        The server needs to reach <code>github.com</code> (HTTPS). A panel set up with its own release mirror downloads from
        there instead.
      </Note>
    </HelpGuide>
  );
}

/** A CouchDB connection: the document screens with Mango and _rev. */
export function CouchGuide({ port }: { port: number }) {
  const where = port || 5984;
  return (
    <HelpGuide title="Need help? CouchDB databases and documents">
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          <strong>Browse</strong>: each CouchDB database is listed on the left. Filter takes a Mango selector such as{" "}
          <code>{'{ "type": "order" }'}</code>; Sort takes <code>{'{ "_id": -1 }'}</code> (other fields need an index).
        </li>
        <li>
          <strong>Query</strong> runs a Mango query with <code>_find</code>: a <code>selector</code>, the <code>fields</code>{" "}
          to return and a <code>limit</code>. It only reads.
        </li>
      </ul>
      <GuideHeading>Changing documents</GuideHeading>
      <p>
        Admins on a read-write connection get <em>New document</em>, <em>Edit</em> and <em>Delete</em>. Each shows the exact
        request first, asks for your password, and goes to the audit log. An edit keeps the document&apos;s <code>_rev</code>:
        if someone saved it since you opened it, CouchDB refuses the save instead of losing their change.
      </p>
      <Warning>
        A deleted document stays as a small tombstone so other copies learn of the delete; there is no undo. Keep CouchDB bound
        to <code>127.0.0.1</code> with an admin password.
      </Warning>
      <GuideHeading>Checking it from the server</GuideHeading>
      <Command text={`curl -u admin http://127.0.0.1:${where}/_up`} />
      <GuideHeading>Using Fauxton from your computer (SSH tunnel)</GuideHeading>
      <p>
        Run this and leave it open, then go to <code>http://127.0.0.1:{where}/_utils</code>:
      </p>
      <TunnelCommand port={where} />
    </HelpGuide>
  );
}

/** Browse for graph databases (Neo4j). */
export function GraphGuide() {
  return (
    <HelpGuide title="Need help? Browsing a graph">
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          <strong>Labels</strong> group nodes (<code>Person</code>, <code>Order</code>); <strong>relationship types</strong>{" "}
          name the links between them (<code>BOUGHT</code>). Pick one on the left to list its nodes or relationships, 100 at a
          time. The counts come from Neo4j&apos;s own statistics, so they are instant.
        </li>
        <li>Click a node to see its neighbours drawn around it; click a neighbour to move there.</li>
        <li>
          Everything here runs in a <strong>read</strong> transaction, which Neo4j itself enforces: browsing can never change
          the graph.
        </li>
      </ul>
      <GuideHeading>Connecting</GuideHeading>
      <p>
        Use the Bolt port (7687), not the browser port (7474). The panel connects straight to the address you give, never
        through cluster routing, so point it at the server that holds the database.
      </p>
      <Note>
        TLS <strong>Verify</strong> needs a certificate that names the server&apos;s IP address. For a certificate issued for a
        name only, use <strong>Require</strong> (encrypted, not checked) or connect through an SSH tunnel.
      </Note>
    </HelpGuide>
  );
}

/** A time-series page (InfluxDB 2): buckets, measurements, Flux and InfluxQL, writes and deletes. */
export function TimeSeriesGuide({ port }: { port: number }) {
  const where = port || 8086;
  return (
    <HelpGuide title="Need help? Buckets, measurements and queries">
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          <strong>Browse</strong>: pick a bucket, then a measurement, to see its fields, tags and newest points as a chart and a
          table. Measurements with no points in the last 30 days don&apos;t show.
        </li>
        <li>
          <strong>Query</strong> runs Flux or InfluxQL. A result with a time column and numbers is also drawn as a chart (two
          lines at most: filter to the series you want).
        </li>
        <li>InfluxQL reads the bucket picked above the editor; it uses the bucket&apos;s DBRP mapping, which InfluxDB 2.4 and later make for every bucket.</li>
      </ul>
      <GuideHeading>Why read-only</GuideHeading>
      <p>
        Flux that writes (<code>to()</code>, or a package that sends data out) and InfluxQL other than <code>SELECT</code>,{" "}
        <code>SHOW</code> and <code>EXPLAIN</code> are refused unless the connection is read-write, you are an admin, you tick
        the box and confirm your password. <code>DROP</code> and <code>DELETE</code> also ask you to type the bucket&apos;s name.
      </p>
      <GuideHeading>Writing and deleting points</GuideHeading>
      <p>
        <em>Write points</em> takes line protocol, one point per line, for example{" "}
        <code>cpu,host=web1 usage=12.5 1767225600</code> (timestamp in the unit you pick; leave it out for &quot;now&quot;).{" "}
        <em>Delete a time range</em> removes every matching point between two times, after you type the bucket&apos;s name.
      </p>
      <Warning>
        Deleted points can&apos;t be brought back, and InfluxDB doesn&apos;t say how many went. Narrow the filter (
        <code>_measurement=&quot;cpu&quot;</code>) before deleting.
      </Warning>
      <GuideHeading>Checking it from the server</GuideHeading>
      <Command text={`curl -s http://127.0.0.1:${where}/health`} />
      <GuideHeading>Using the InfluxDB UI from your computer (SSH tunnel)</GuideHeading>
      <p>
        Run this and leave it open, then go to <code>http://127.0.0.1:{where}</code>:
      </p>
      <TunnelCommand port={where} />
    </HelpGuide>
  );
}

/** The Cypher editor. */
export function CypherGuide() {
  return (
    <HelpGuide title="Need help? Cypher">
      <p>
        Write Cypher and press <kbd>Ctrl</kbd>+<kbd>Enter</kbd>. Rows show as a table; nodes and relationships in the result can
        also be shown as a graph. Add a <code>LIMIT</code>: only the first rows are kept.
      </p>
      <Command text={"MATCH (p:Person)-[r:KNOWS]->(q) RETURN p, r, q LIMIT 25"} />
      <GuideHeading>Changing data</GuideHeading>
      <p>
        On a <strong>read-write</strong> connection, admins can tick <em>Allow writes</em> to run <code>CREATE</code>,{" "}
        <code>MERGE</code>, <code>SET</code> or <code>DELETE</code>, after typing their password. Without it, Neo4j refuses
        any write.
      </p>
      <Warning>
        <code>DETACH DELETE</code> or <code>DELETE</code> without a <code>WHERE</code>, and <code>DROP</code>, ask you to type
        the database&apos;s name first. There is no undo: run the same <code>MATCH</code> with <code>RETURN count(*)</code>{" "}
        first to see how much it would touch.
      </Warning>
    </HelpGuide>
  );
}

/** Browse rules for wide-column tables (Cassandra, ScyllaDB). */
export function WideColumnGuide() {
  return (
    <HelpGuide title="Need help? Cassandra tables">
      <p>
        Cassandra keeps each table&apos;s rows grouped by its <strong>partition key</strong> and can only find rows quickly
        when it knows which partition to read. So Browse asks you to:
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          Give every partition-key column with <strong>=</strong> before filtering. With no filter it lists the first rows it
          finds, page by page.
        </li>
        <li>
          Then narrow by the clustering columns in order, left to right; only the last one you give may use{" "}
          <code>&lt;</code> or <code>&gt;</code>.
        </li>
        <li>Sort only by the first clustering column, within one partition. Other columns can&apos;t be filtered here.</li>
      </ul>
      <Note>
        The panel never adds <code>ALLOW FILTERING</code>: on a big table it reads every node in the cluster. For other
        searches, write CQL in the Query tab.
      </Note>
    </HelpGuide>
  );
}
