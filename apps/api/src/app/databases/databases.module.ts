import { Module } from '@nestjs/common';
import { lookup } from 'node:dns/promises';
import { DatabaseFlavourController } from './controllers/database-flavour.controller';
import { DatabaseHealthController } from './controllers/database-health.controller';
import { DatabasesController } from './controllers/databases.controller';
import { DatabasesGraphController } from './controllers/databases-graph.controller';
import { DatabasesNosqlController } from './controllers/databases-nosql.controller';
import { DatabaseSearchController } from './controllers/database-search.controller';
import { DatabaseTimeSeriesController } from './controllers/database-time-series.controller';
import { ClickhouseEngine } from './engines/clickhouse.engine';
import { CouchdbEngine } from './engines/couchdb.engine';
import { DriverPacksController } from './controllers/driver-packs.controller';
import { CassandraEngine } from './engines/cassandra.engine';
import { DATABASE_ENGINES } from './engines/database-engine';
import {
  ElasticsearchEngine,
  OpensearchEngine,
} from './engines/elasticsearch.engine';
import { InfluxdbEngine } from './engines/influxdb.engine';
import { MemcachedEngine } from './engines/memcached.engine';
import { MongodbEngine } from './engines/mongodb.engine';
import { MssqlEngine } from './engines/mssql.engine';
import { MariadbEngine, MysqlEngine } from './engines/mysql.engine';
import { Neo4jEngine } from './engines/neo4j.engine';
import { OracleEngine } from './engines/oracle.engine';
import { PostgresqlEngine } from './engines/postgresql.engine';
import { RedisEngine, ValkeyEngine } from './engines/redis.engine';
import { SqliteEngine } from './engines/sqlite.engine';
import { DATABASES_REPOSITORY } from './repositories/databases.repository';
import {
  DRIVER_PACK_SOURCE,
  HttpDriverPackSource,
} from './providers/driver-pack-source.provider';
import { SqliteDatabasesRepository } from './repositories/sqlite-databases.repository';
import { DatabaseAuditService } from './services/database-audit.service';
import { DatabaseBrowserService } from './services/database-browser.service';
import { DatabaseChangesService } from './services/database-changes.service';
import { DatabaseConnectionsService } from './services/database-connections.service';
import { DatabaseFlavourService } from './services/database-flavour.service';
import { DatabaseHealthService } from './services/database-health.service';
import { DatabaseDocumentsService } from './services/database-documents.service';
import { DatabaseGraphService } from './services/database-graph.service';
import { DatabaseKeyValueService } from './services/database-key-value.service';
import { DatabaseDumpsService } from './services/database-dumps.service';
import { DatabasePoolsService } from './services/database-pools.service';
import {
  DatabaseRunnerService,
  DNS_LOOKUP,
} from './services/database-runner.service';
import { DatabaseSearchService } from './services/database-search.service';
import { DatabaseSecretsService } from './services/database-secrets.service';
import { DatabaseTimeSeriesService } from './services/database-time-series.service';
import { DatabaseUpdatesService } from './services/database-updates.service';
import {
  DRIVER_LOADER,
  DriverPacksService,
} from './services/driver-packs.service';
import { DatabaseTunnelsService } from './services/database-tunnels.service';
import { SavedDatabaseProbe } from './services/saved-database-probe.service';

/**
 * Databases (Phase 7.1–7.5): saved connections, this server's databases,
 * and read-only-by-default browsers for SQL, key-value, document, search,
 * time-series and graph databases. One adapter per engine in engines/, listed under
 * DATABASE_ENGINES (PLAN.md 5.9.3).
 */
@Module({
  controllers: [
    DatabasesController,
    DatabasesNosqlController,
    DatabasesGraphController,
    DatabaseHealthController,
    DatabaseSearchController,
    DatabaseTimeSeriesController,
    DriverPacksController,
    DatabaseFlavourController,
  ],
  providers: [
    { provide: DATABASES_REPOSITORY, useClass: SqliteDatabasesRepository },
    { provide: DRIVER_PACK_SOURCE, useClass: HttpDriverPackSource },
    DriverPacksService,
    // Engines on driver packs load their driver through this.
    { provide: DRIVER_LOADER, useExisting: DriverPacksService },
    {
      provide: DNS_LOOKUP,
      useValue: (host: string) => lookup(host, { all: true, verbatim: true }),
    },
    PostgresqlEngine,
    MysqlEngine,
    MariadbEngine,
    SqliteEngine,
    RedisEngine,
    ValkeyEngine,
    MongodbEngine,
    MemcachedEngine,
    // HTTP engines (7.5): Node's http/https, no dependency.
    ClickhouseEngine,
    ElasticsearchEngine,
    OpensearchEngine,
    CouchdbEngine,
    InfluxdbEngine,
    MssqlEngine,
    OracleEngine,
    CassandraEngine,
    Neo4jEngine,
    {
      provide: DATABASE_ENGINES,
      inject: [
        PostgresqlEngine,
        MysqlEngine,
        MariadbEngine,
        SqliteEngine,
        RedisEngine,
        ValkeyEngine,
        MongodbEngine,
        MemcachedEngine,
        ClickhouseEngine,
        ElasticsearchEngine,
        OpensearchEngine,
        CouchdbEngine,
        InfluxdbEngine,
        MssqlEngine,
        OracleEngine,
        CassandraEngine,
        Neo4jEngine,
      ],
      useFactory: (...engines: unknown[]) => engines,
    },
    DatabaseSecretsService,
    DatabasePoolsService,
    DatabaseTunnelsService,
    DatabaseRunnerService,
    DatabaseConnectionsService,
    DatabaseBrowserService,
    DatabaseHealthService,
    DatabaseUpdatesService,
    DatabaseFlavourService,
    SavedDatabaseProbe,
    DatabaseKeyValueService,
    DatabaseDocumentsService,
    DatabaseAuditService,
    DatabaseChangesService,
    DatabaseDumpsService,
    DatabaseSearchService,
    DatabaseTimeSeriesService,
    DatabaseGraphService,
  ],
  // The alerts module watches saved connections (database_down).
  exports: [SavedDatabaseProbe],
})
export class DatabasesModule {}
