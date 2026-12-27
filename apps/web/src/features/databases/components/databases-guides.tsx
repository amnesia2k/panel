import { Command, GuideHeading, HelpGuide, Note, Step, Steps, Warning } from "@/components/help/help-guide";

/** The Databases list: what is shown and the two ways in. */
export function DatabasesGuide() {
  return (
    <HelpGuide title="Need help? Databases">
      <p>
        Browse tables and run SQL against PostgreSQL, MySQL, MariaDB and SQLite, on this server or anywhere the server can reach.
        Every connection opens <strong>read-only</strong> unless you say otherwise.
      </p>
      <GuideHeading>Two ways in</GuideHeading>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          <strong>Found on this server</strong>: databases the panel spotted running here (or SQLite files in your apps&apos;
          folders). Use <em>Let the panel log in</em> to have it make its own database account, or open a SQLite file directly.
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
          A database on this server is usually <code>127.0.0.1</code> (PostgreSQL port 5432, MySQL/MariaDB 3306), or a socket
          such as <code>/run/mysqld/mysqld.sock</code>.
        </Step>
        <Step title="Or paste a connection string">
          Your app&apos;s <code>DATABASE_URL</code> works as is. The password in it is stored encrypted; the string itself is not
          kept.
        </Step>
        <Step title="Test, then save">Test tries to log in and shows the server&apos;s version, or why it failed.</Step>
      </Steps>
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
      <GuideHeading>Doing it yourself over SSH (PostgreSQL)</GuideHeading>
      <Command text={"sudo -u postgres psql -c \"CREATE ROLE panel_reader LOGIN PASSWORD 'choose-one'\""} />
      <Command text={"sudo -u postgres psql -d DBNAME -c \"GRANT pg_read_all_data TO panel_reader\""} />
    </HelpGuide>
  );
}

/** A connection's page: Browse and Query, plus reaching it from a desktop client. */
export function DatabaseGuide() {
  return (
    <HelpGuide title="Need help? Browsing and querying">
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
