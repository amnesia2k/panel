import { Module } from '@nestjs/common';
import { lookup } from 'node:dns/promises';
import { DatabaseHealthController } from './controllers/database-health.controller';
import { DatabasesController } from './controllers/databases.controller';
import { DATABASE_ENGINES } from './engines/database-engine';
import { MariadbEngine, MysqlEngine } from './engines/mysql.engine';
import { PostgresqlEngine } from './engines/postgresql.engine';
import { SqliteEngine } from './engines/sqlite.engine';
import { DATABASES_REPOSITORY } from './repositories/databases.repository';
import { SqliteDatabasesRepository } from './repositories/sqlite-databases.repository';
import { DatabaseBrowserService } from './services/database-browser.service';
import { DatabaseConnectionsService } from './services/database-connections.service';
import { DatabaseHealthService } from './services/database-health.service';
import { DatabasePoolsService } from './services/database-pools.service';
import {
  DatabaseRunnerService,
  DNS_LOOKUP,
} from './services/database-runner.service';
import { DatabaseSecretsService } from './services/database-secrets.service';
import { SavedDatabaseProbe } from './services/saved-database-probe.service';

/**
 * Databases (Phase 7.1): saved connections, this server's databases, and
 * a read-only-by-default browser and query editor. One adapter per engine
 * in engines/, listed under DATABASE_ENGINES (PLAN.md 5.9.3).
 */
@Module({
  controllers: [DatabasesController, DatabaseHealthController],
  providers: [
    { provide: DATABASES_REPOSITORY, useClass: SqliteDatabasesRepository },
    {
      provide: DNS_LOOKUP,
      useValue: (host: string) => lookup(host, { all: true, verbatim: true }),
    },
    PostgresqlEngine,
    MysqlEngine,
    MariadbEngine,
    SqliteEngine,
    {
      provide: DATABASE_ENGINES,
      inject: [PostgresqlEngine, MysqlEngine, MariadbEngine, SqliteEngine],
      useFactory: (...engines: unknown[]) => engines,
    },
    DatabaseSecretsService,
    DatabasePoolsService,
    DatabaseRunnerService,
    DatabaseConnectionsService,
    DatabaseBrowserService,
    DatabaseHealthService,
    SavedDatabaseProbe,
  ],
  // The alerts module watches saved connections (database_down).
  exports: [SavedDatabaseProbe],
})
export class DatabasesModule {}
