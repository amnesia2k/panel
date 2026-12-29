import { Command, GuideHeading, HelpGuide, Note, Warning } from "@/components/help/help-guide";
import type { DataModel } from "../databases-contracts";

type Model = DataModel;

/** Overview: reading the numbers, per data model. */
export function OverviewGuide({ model }: { model: Model }) {
  return (
    <HelpGuide title="Need help? Reading the overview">
      <p>The database&apos;s own statistics, refreshed every 30 seconds. Nothing here changes anything.</p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          <strong>Connections</strong>: in use against the server&apos;s limit. Near the limit, apps start getting &quot;too many
          connections&quot;. Usually the fix is a connection pool in the app, not a higher limit.
        </li>
        {model === "relational" ? (
          <li>
            <strong>Cache / buffer pool hit rate</strong>: reads served from memory. Above 99% is normal for an app&apos;s database;
            lower for long means the data doesn&apos;t fit in memory (PostgreSQL&apos;s <code>shared_buffers</code>, InnoDB&apos;s{" "}
            <code>innodb_buffer_pool_size</code>), or the server needs more RAM.
          </li>
        ) : null}
        {model === "key-value" ? (
          <li>
            <strong>Memory and evictions</strong>: Redis and Memcached keep everything in RAM. At the memory limit they drop keys
            (evictions) or, with <code>noeviction</code>, refuse writes. Evictions are normal for a cache, a problem for data
            you need to keep.
          </li>
        ) : null}
        {model === "graph" ? (
          <li>
            <strong>Nodes and relationships</strong>: Neo4j&apos;s own counts, read from its statistics rather than by counting.
            A count that jumps by thousands between refreshes is usually an import or a runaway <code>MERGE</code>.
          </li>
        ) : null}
        {model === "document" ? (
          <li>
            <strong>Operation counts</strong>: reads, writes and commands since MongoDB started. Look twice a minute apart to see
            the rate. A WiredTiger cache near 100% means the data the app uses doesn&apos;t fit in RAM.
          </li>
        ) : null}
        {model === "search" ? (
          <li>
            <strong>Cluster health and heap</strong>: yellow on one server is normal (a replica has no second node to live on);
            red means some data can&apos;t be read. A JVM heap that stays above 85% leads to slow searches and, at the limit,
            refused requests.
          </li>
        ) : null}
        {model === "time-series" ? (
          <li>
            <strong>Health check and heap</strong>: <code>pass</code> means InfluxDB is ready to read and write. Bucket sizes
            aren&apos;t reported by InfluxDB 2, so the list shows names only.
          </li>
        ) : null}
        <li>
          <strong>Replication</strong>: whether this server copies another (a replica, read-only) or is copied. A replica far
          behind serves old data.
        </li>
        <li>
          <strong>A newer version</strong>: shown for engines the panel installed, when apt has a newer package. It comes from
          the package lists as of the last <code>apt update</code>.
        </li>
      </ul>
      <Note>
        Some numbers need rights the login may not have; the notes under the figures say which. The panel&apos;s own read-only
        login sees less than an admin login, on purpose.
      </Note>
    </HelpGuide>
  );
}

/** Activity: running and slow queries, and when to stop one. */
export function ActivityGuide({ model }: { model: Model }) {
  if (model === "key-value") return <KeyValueActivityGuide />;
  if (model === "document") return <DocumentActivityGuide />;
  return (
    <HelpGuide title="Need help? Running and slow queries">
      <p>
        Statements running right now, refreshed every 5 seconds while this tab is open, and the statements that took the most
        time overall.
      </p>
      <GuideHeading>Stopping a query</GuideHeading>
      <p>
        <strong>Cancel</strong> stops the statement; the app keeps its connection and gets an error for that one statement.{" "}
        <strong>End session</strong> closes the connection too and rolls back its open transaction. Try Cancel first.
      </p>
      <Warning>
        Stopping a query interrupts whatever the app was doing: a half-finished import is rolled back, a migration may need to
        run again. Only stop what you recognise as stuck (a very old query, or one everything else waits on).
      </Warning>
      <GuideHeading>Turning on slow-query statistics</GuideHeading>
      <p>PostgreSQL: load pg_stat_statements, restart, then create the extension in the database.</p>
      <Command text="ALTER SYSTEM SET shared_preload_libraries = 'pg_stat_statements';" />
      <Command text="sudo systemctl restart postgresql" />
      <Command text="CREATE EXTENSION IF NOT EXISTS pg_stat_statements;" />
      <p>MySQL and MariaDB: statistics come from performance_schema; the login needs to read it.</p>
      <Command text="GRANT SELECT ON performance_schema.* TO 'user'@'localhost';" />
      <Note>
        Restarting PostgreSQL drops every connection for a moment: do it at a quiet time on a server in production.
      </Note>
    </HelpGuide>
  );
}

/** Redis and Valkey: clients, the slow log, and ending a client. */
function KeyValueActivityGuide() {
  return (
    <HelpGuide title="Need help? Clients and the slow log">
      <p>
        Redis runs one command at a time, so instead of running queries this lists the connected clients (CLIENT LIST) and the
        last command each ran, never its values. Below, the slowest recent commands from the slow log (SLOWLOG GET).
      </p>
      <GuideHeading>Ending a client</GuideHeading>
      <p>
        <strong>End client</strong> closes that connection (CLIENT KILL ID). The app reconnects on its own if it is written to;
        a worker waiting on a queue (BLPOP) gives up its wait.
      </p>
      <Warning>
        Only end a client you recognise: a replica&apos;s link or another app&apos;s worker looks the same as a stuck one.
      </Warning>
      <Note>
        Listing clients and reading the slow log need an administrator login (the @admin ACL category). The panel&apos;s own
        account leaves those out on purpose.
      </Note>
    </HelpGuide>
  );
}

/** MongoDB: currentOp, the profiler, and killOp. */
function DocumentActivityGuide() {
  return (
    <HelpGuide title="Need help? Running and slow operations">
      <p>
        Operations running now (currentOp), refreshed every 5 seconds, and the slowest ones the profiler recorded in the
        connection&apos;s database.
      </p>
      <GuideHeading>Cancelling an operation</GuideHeading>
      <p>
        <strong>Cancel</strong> stops it at its next safe point (killOp); the app keeps its connection and gets an error. A
        write over many documents may be left half done unless it ran in a transaction.
      </p>
      <Warning>Only cancel what you recognise as stuck: an index build or a migration may have to start again.</Warning>
      <GuideHeading>Turning on the profiler</GuideHeading>
      <p>For slow operations only (over 100 ms), in one database. It adds a little work to each operation.</p>
      <Command text={'db.getSiblingDB("app").setProfilingLevel(1, { slowms: 100 })'} />
      <Note>
        Seeing other logins&apos; operations needs the clusterMonitor role, and cancelling them the killop privilege
        (clusterManager or hostManager).
      </Note>
    </HelpGuide>
  );
}

/** Users: what's listed and where to change it. */
export function UsersGuide() {
  return (
    <HelpGuide title="Need help? Database accounts">
      <p>
        The accounts and roles on this database server, read-only. To give an app its own database and account, use{" "}
        <strong>Add a database and account for an app</strong> here, or <strong>New database</strong> on the engine&apos;s row in
        Databases: it shows exactly what it will run first.
      </p>
      <Note>
        On MySQL and MariaDB the account list lives in <code>mysql.user</code>, next to the password hashes, so the panel&apos;s own
        login can&apos;t read it. Connect with an administrator login to see it here.
      </Note>
    </HelpGuide>
  );
}
