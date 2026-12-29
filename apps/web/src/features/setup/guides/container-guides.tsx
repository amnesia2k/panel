import { Command, GuideHeading, HelpGuide, Note, Step, Steps, Warning } from "@/components/help/help-guide";
import { type GuideContext, valueOr } from "./guide-context";

interface Engine {
  name: string;
  port: number;
  url: (port: number) => string;
  shell: string;
}

const POSTGRES: Engine = {
  name: "PostgreSQL",
  port: 5432,
  url: (p) => `postgresql://postgres:YOUR_PASSWORD@127.0.0.1:${p}/postgres`,
  shell: "psql -U postgres",
};

/** How to reach each engine the container recipe offers, by image prefix. */
const CONNECT: Record<string, Engine> = {
  postgres: POSTGRES,
  mysql: { name: "MySQL", port: 3306, url: (p) => `mysql://root:YOUR_PASSWORD@127.0.0.1:${p}/`, shell: "mysql -u root -p" },
  mariadb: { name: "MariaDB", port: 3306, url: (p) => `mysql://root:YOUR_PASSWORD@127.0.0.1:${p}/`, shell: "mariadb -u root -p" },
  redis: { name: "Redis", port: 6379, url: (p) => `redis://:YOUR_PASSWORD@127.0.0.1:${p}`, shell: "redis-cli --askpass" },
  valkey: { name: "Valkey", port: 6379, url: (p) => `redis://:YOUR_PASSWORD@127.0.0.1:${p}`, shell: "valkey-cli --askpass" },
  mongo: { name: "MongoDB", port: 27017, url: (p) => `mongodb://admin:YOUR_PASSWORD@127.0.0.1:${p}/?authSource=admin`, shell: "mongosh -u admin" },
  mssql: { name: "SQL Server", port: 1433, url: (p) => `sqlserver://sa:YOUR_PASSWORD@127.0.0.1:${p}`, shell: "/opt/mssql-tools18/bin/sqlcmd -C -S localhost -U sa" },
  clickhouse: { name: "ClickHouse", port: 8123, url: (p) => `http://admin:YOUR_PASSWORD@127.0.0.1:${p}`, shell: "clickhouse-client --user admin --ask-password" },
  couchdb: { name: "CouchDB", port: 5984, url: (p) => `http://admin:YOUR_PASSWORD@127.0.0.1:${p}`, shell: "curl -u admin http://127.0.0.1:5984/_up" },
  influxdb: { name: "InfluxDB", port: 8086, url: (p) => `http://127.0.0.1:${p} (user admin, org panel, bucket default)`, shell: "influx ping" },
  neo4j: { name: "Neo4j", port: 7687, url: (p) => `neo4j://neo4j:YOUR_PASSWORD@127.0.0.1:${p}`, shell: "cypher-shell -u neo4j" },
  elasticsearch: { name: "Elasticsearch", port: 9200, url: (p) => `http://elastic:YOUR_PASSWORD@127.0.0.1:${p}`, shell: "curl -u elastic http://127.0.0.1:9200" },
  "opensearchproject/opensearch": { name: "OpenSearch", port: 9200, url: (p) => `https://admin:YOUR_PASSWORD@127.0.0.1:${p} (its own certificate)`, shell: "curl -k -u admin https://127.0.0.1:9200" },
  cassandra: { name: "Cassandra", port: 9042, url: (p) => `127.0.0.1:${p} (CQL, no login)`, shell: "cqlsh" },
};

export function DatabaseContainerGuide({ values }: GuideContext) {
  const name = valueOr(values, "name", "shop-db");
  const image = valueOr(values, "image", "postgres:17");
  const engine = CONNECT[image.split(":")[0] ?? ""] ?? POSTGRES;
  const asked = typeof values.port === "number" && values.port > 0 ? values.port : engine.port;
  return (
    <HelpGuide title="Need help? What you get, and connecting to it">
      <p>
        {engine.name} runs in Docker from its official image, pinned to an exact build. It listens on 127.0.0.1 only, keeps its data in
        the Docker volume <code>panel-db-{name}_data</code>, and restarts with the server. Port 0 picks {engine.port}, or the next free
        one if something already uses it: the preview shows which.
      </p>
      <Warning>
        Save the password in a password manager before you apply. It is only kept in <code>/srv/panel-databases/{name}/.env</code>{" "}
        (root only).
      </Warning>
      <GuideHeading>Connect your app</GuideHeading>
      <Command text={engine.url(asked)} />
      <Note>Then add it in Databases (it shows up there as found on this server) to browse it from the panel.</Note>
      <GuideHeading>A shell inside the container</GuideHeading>
      <Command text={`sudo docker compose -p panel-db-${name} -f /srv/panel-databases/${name}/compose.yaml exec db ${engine.shell}`} />
      <Steps>
        <Step title="Undo stops and removes the container and its folder, and keeps the data volume." />
        <Step title="To delete it later, use “Delete a database container”. The data goes only if you type the name again." />
      </Steps>
      <Note>MongoDB 5 and later need a CPU with AVX; very old or emulated VPS CPUs don't have it, and the job then fails and is undone.</Note>
      <Note>
        Elasticsearch and OpenSearch need 4 GB of RAM or more. They also need the kernel setting <code>vm.max_map_count</code> at
        262144 or more: the preview shows it raised in <code>/etc/sysctl.d/60-panel-db-{name}.conf</code> when it is lower, and
        undo puts it back. Their Java heap is half the container's memory.
      </Note>
      <Warning>
        Cassandra's official image has no password setting: it accepts connections without a login, from this server only. Don't
        run it on a server where you don't trust every account.
      </Warning>
    </HelpGuide>
  );
}

export function DatabaseContainerRemoveGuide({ values }: GuideContext) {
  const name = valueOr(values, "name", "shop-db");
  return (
    <HelpGuide title="Need help? What deleting a database container does">
      <p>
        The container stops and is removed, with <code>/srv/panel-databases/{name}</code> and its .env. Leave the second box empty and
        the data volume <code>panel-db-{name}_data</code> stays: a new container with the same name picks it up again, with the old
        password.
      </p>
      <Command
        label="Want a copy of the data first? This saves the volume to a file in your home folder:"
        text={`sudo docker run --rm -v panel-db-${name}_data:/data -v ~/:/backup alpine tar czf /backup/${name}-data.tgz -C /data .`}
      />
      <Warning>
        Typing the name again deletes the data for good. Stop the apps that use it first, or they will fail when it goes.
      </Warning>
    </HelpGuide>
  );
}
