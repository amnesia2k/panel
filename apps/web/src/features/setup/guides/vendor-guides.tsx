import { Command, GuideHeading, HelpGuide, Note, PlatformTabs, Step, Steps, Warning } from "@/components/help/help-guide";
import { openTerminal } from "@/components/help/platform";
import type { GuideContext } from "./guide-context";

/** Shown first in every guide: the panel never keeps the admin password. */
function SavePassword({ account }: { account: string }) {
  return (
    <Warning>
      Save the password for <code>{account}</code> in a password manager before you apply. The panel doesn't keep it, and it
      can't show it again.
    </Warning>
  );
}

/**
 * An SSH tunnel for an engine with a screen of its own (or two ports, like
 * Neo4j's): each server port is reached on the same number locally plus 1.
 */
function BrowserTunnel({ ports, me, host, open }: { ports: number[]; me: string; host: string; open: string }) {
  const forwards = ports.map((port) => `-L ${port + 1}:127.0.0.1:${port}`).join(" ");
  return (
    <PlatformTabs>
      {(platform) => (
        <Steps>
          <Step title={`${openTerminal(platform)} Then run, and leave the window open:`}>
            <Command text={`ssh -N ${forwards} ${me}@${host}`} />
            <Note>It looks like it hangs: that's the tunnel running. Ctrl+C closes it.</Note>
          </Step>
          <Step title={open} />
        </Steps>
      )}
    </PlatformTabs>
  );
}

/** Where undo leaves things: the data stays, whatever is removed. */
function UndoKeepsData({ data }: { data: string }) {
  return (
    <Note>
      Undo removes the package and the panel's settings files, and keeps the data in <code>{data}</code>: installing again
      picks it up with its old accounts. InfluxDB and Neo4j keep their admin login in that data, so the panel can't set a new
      one there: the job stops at the password step and is undone, and nothing in the data changes.
    </Note>
  );
}

export function ClickhouseGuide({ host, me }: GuideContext) {
  return (
    <HelpGuide title="Need help? What you get, and connecting to it">
      <SavePassword account="default" />
      <p>
        ClickHouse from ClickHouse's own repository, started now and at every boot. It listens on 127.0.0.1 only (HTTP on
        port 8123, its native protocol on 9000), uses at most half the RAM, and asks for the password of its admin account,{" "}
        <code>default</code>.
      </p>
      <Command label="Check it from the server (it asks for the password):" text="clickhouse-client --ask-password" />
      <Command label="The address for your app's .env:" text="CLICKHOUSE_URL=http://default:YOUR_PASSWORD@127.0.0.1:8123" />
      <Note>
        Give each app its own account rather than <code>default</code>: in clickhouse-client, run{" "}
        <code>CREATE USER my_app IDENTIFIED BY '…'</code> and <code>GRANT SELECT, INSERT ON my_db.* TO my_app</code>.
      </Note>
      <GuideHeading>From your computer (DBeaver, DataGrip…)</GuideHeading>
      <BrowserTunnel ports={[8123]} me={me} host={host} open="Connect to host 127.0.0.1, port 8124, user default." />
      <Warning>Don't open ports 8123 or 9000 in the firewall.</Warning>
      <UndoKeepsData data="/var/lib/clickhouse" />
    </HelpGuide>
  );
}

/** Elasticsearch and OpenSearch share the shape; their tools differ. */
interface SearchEngine {
  name: string;
  account: string;
  check: string;
  data: string;
}

function SearchGuide({ engine, host, me }: { engine: SearchEngine } & GuideContext) {
  return (
    <HelpGuide title="Need help? What you get, memory, and connecting to it">
      <SavePassword account={engine.account} />
      <p>
        {engine.name} from its own repository, started now and at every boot. It listens on 127.0.0.1 port 9200 only, over
        HTTPS with a certificate of its own, and asks for a login as <code>{engine.account}</code>.
      </p>
      <Note>
        It needs a server with 4 GB of RAM or more; below that the recipe says so and changes nothing. Its Java heap is set
        to a quarter of the RAM, so your apps keep the rest.
      </Note>
      <Command label="Check it from the server (it asks for the password):" text={engine.check} />
      <Note>
        <code>-k</code> skips the certificate check: the certificate is made on this server, not by a public authority.
        Apps on this server connect to <code>https://127.0.0.1:9200</code> the same way, or trust the certificate file.
      </Note>
      <GuideHeading>From your computer</GuideHeading>
      <BrowserTunnel ports={[9200]} me={me} host={host} open="Then point your tool at https://127.0.0.1:9201." />
      <Warning>Don't open port 9200 in the firewall: search servers on the internet are scanned for all day.</Warning>
      <UndoKeepsData data={engine.data} />
    </HelpGuide>
  );
}

export function ElasticsearchGuide(context: GuideContext) {
  return (
    <SearchGuide
      {...context}
      engine={{
        name: "Elasticsearch 9",
        account: "elastic",
        check: "curl -k -u elastic https://127.0.0.1:9200",
        data: "/var/lib/elasticsearch",
      }}
    />
  );
}

export function OpensearchGuide(context: GuideContext) {
  return (
    <SearchGuide
      {...context}
      engine={{
        name: "OpenSearch 3",
        account: "admin",
        check: "curl -k -u admin https://127.0.0.1:9200",
        data: "/var/lib/opensearch",
      }}
    />
  );
}

export function CouchdbGuide({ host, me }: GuideContext) {
  return (
    <HelpGuide title="Need help? What you get, and connecting to it">
      <SavePassword account="admin" />
      <p>
        Apache CouchDB 3 from Apache's own repository, as a single node, started now and at every boot. It listens on
        127.0.0.1 port 5984 only and asks for a login as <code>admin</code>. The panel writes that login hashed, never as
        plain text.
      </p>
      <Note>
        Apache publishes it for Debian 12 and 13 and Ubuntu 22.04 and 24.04. Elsewhere the recipe says so and changes nothing.
      </Note>
      <Command label="Check it from the server (it asks for the password):" text="curl -u admin http://127.0.0.1:5984/_all_dbs" />
      <Command label="The address for your app's .env:" text="COUCHDB_URL=http://admin:YOUR_PASSWORD@127.0.0.1:5984" />
      <GuideHeading>CouchDB's own screens (Fauxton), from your computer</GuideHeading>
      <BrowserTunnel ports={[5984]} me={me} host={host} open="Open http://127.0.0.1:5985/_utils in your browser and log in as admin." />
      <Warning>Don't open port 5984 in the firewall.</Warning>
      <UndoKeepsData data="/var/lib/couchdb" />
    </HelpGuide>
  );
}

export function InfluxdbGuide({ host, me }: GuideContext) {
  return (
    <HelpGuide title="Need help? What you get, and connecting to it">
      <SavePassword account="admin" />
      <p>
        InfluxDB 2 and its <code>influx</code> command, from InfluxData's own repository, started now and at every boot. It
        listens on 127.0.0.1 port 8086 only. The panel runs its first setup: the account <code>admin</code>, the organisation{" "}
        <code>panel</code> and a first bucket, <code>default</code>.
      </p>
      <Steps>
        <Step title="Open InfluxDB's screens from your computer, and log in as admin:">
          <BrowserTunnel ports={[8086]} me={me} host={host} open="Open http://127.0.0.1:8087 in your browser." />
        </Step>
        <Step title="Under Load Data › API Tokens, make a token for each app, with access to its bucket only." />
        <Step title="In the app's .env:">
          <Command text={"INFLUX_URL=http://127.0.0.1:8086\nINFLUX_ORG=panel\nINFLUX_TOKEN=THE_APP_TOKEN"} />
        </Step>
      </Steps>
      <Command label="Check it from the server:" text="influx ping --host http://127.0.0.1:8086" />
      <Warning>Don't open port 8086 in the firewall.</Warning>
      <UndoKeepsData data="/var/lib/influxdb" />
    </HelpGuide>
  );
}

export function Neo4jGuide({ host, me }: GuideContext) {
  return (
    <HelpGuide title="Need help? What you get, memory, and connecting to it">
      <SavePassword account="neo4j" />
      <p>
        Neo4j Community from Neo4j's own repository, with the Java 21 it needs, started now and at every boot. It listens on
        this server only (Bolt on port 7687, its browser on 7474), and the panel replaces its default password with yours.
      </p>
      <Note>
        Needs 2 GB of RAM or more. Debian 12 packages no Java 21, so there the recipe refuses: use “Database in a container”
        with neo4j:5 instead.
      </Note>
      <Command label="Check it from the server (it asks for the password):" text="cypher-shell -u neo4j 'RETURN 1'" />
      <Command label="The address for your app's .env:" text="NEO4J_URI=neo4j://127.0.0.1:7687" />
      <GuideHeading>Neo4j Browser, from your computer</GuideHeading>
      <BrowserTunnel
        ports={[7474, 7687]}
        me={me}
        host={host}
        open="Open http://127.0.0.1:7475 in your browser and connect to neo4j://127.0.0.1:7688 as neo4j."
      />
      <Note>
        Neo4j sizes its memory from the server's. If your apps run short, see what it suggests with{" "}
        <code>sudo neo4j-admin server memory-recommendation</code>.
      </Note>
      <Warning>Don't open ports 7474 or 7687 in the firewall.</Warning>
      <UndoKeepsData data="/var/lib/neo4j" />
    </HelpGuide>
  );
}
