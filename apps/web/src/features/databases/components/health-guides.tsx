import { Command, GuideHeading, HelpGuide, Note, Warning } from "@/components/help/help-guide";

/** Overview: reading the numbers. */
export function OverviewGuide() {
  return (
    <HelpGuide title="Need help? Reading the overview">
      <p>The database&apos;s own statistics, refreshed every 30 seconds. Nothing here changes anything.</p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          <strong>Connections</strong>: in use against the server&apos;s limit. Near the limit, apps start getting &quot;too many
          connections&quot;. Usually the fix is a connection pool in the app, not a higher limit.
        </li>
        <li>
          <strong>Cache / buffer pool hit rate</strong>: reads served from memory. Above 99% is normal for an app&apos;s database;
          lower for long means the data doesn&apos;t fit in memory (PostgreSQL&apos;s <code>shared_buffers</code>, InnoDB&apos;s{" "}
          <code>innodb_buffer_pool_size</code>), or the server needs more RAM.
        </li>
        <li>
          <strong>Replication</strong>: whether this server copies another (a replica, read-only) or is copied. A replica far
          behind serves old data.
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
export function ActivityGuide() {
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

/** Users: what's listed and where to change it. */
export function UsersGuide() {
  return (
    <HelpGuide title="Need help? Database accounts">
      <p>
        The accounts and roles on this database server, read-only. To give an app its own database and account, use the{" "}
        <strong>PostgreSQL database</strong> or <strong>MariaDB database</strong> form under Server setup: it shows exactly what it
        will run first.
      </p>
      <Note>
        On MySQL and MariaDB the account list lives in <code>mysql.user</code>, next to the password hashes, so the panel&apos;s own
        login can&apos;t read it. Connect with an administrator login to see it here.
      </Note>
    </HelpGuide>
  );
}
