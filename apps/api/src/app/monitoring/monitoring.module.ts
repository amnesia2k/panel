import { Module } from '@nestjs/common';
import { MetricsController } from './controllers/metrics.controller';
import { ProcessesController } from './controllers/processes.controller';
import { SecurityController } from './controllers/security.controller';
import { SystemController } from './controllers/system.controller';
import { LinuxSystemSource } from './providers/linux-system-source.provider';
import { SYSTEM_SOURCE } from './providers/system-source.interface';
import { METRICS_REPOSITORY } from './repositories/metrics.repository';
import { SqliteMetricsRepository } from './repositories/sqlite-metrics.repository';
import { MetricsHistoryService } from './services/metrics-history.service';
import { MetricsRollupService } from './services/metrics-rollup.service';
import { MetricsSamplerService } from './services/metrics-sampler.service';
import { ProcReaderService } from './services/proc-reader.service';
import { ProcessesService } from './services/processes.service';
import { SshSecurityService } from './services/ssh-security.service';
import { ServerUpdatesService } from './services/server-updates.service';
import { SystemInfoService } from './services/system-info.service';

/**
 * Server monitoring (Phase 2): the metrics sampler, its history, the
 * process list, system facts and SSH activity. Reads /proc itself;
 * system.info and security.ssh go through the helper.
 */
@Module({
  controllers: [
    MetricsController,
    ProcessesController,
    SecurityController,
    SystemController,
  ],
  providers: [
    { provide: SYSTEM_SOURCE, useClass: LinuxSystemSource },
    { provide: METRICS_REPOSITORY, useClass: SqliteMetricsRepository },
    ProcReaderService,
    MetricsSamplerService,
    MetricsHistoryService,
    MetricsRollupService,
    ProcessesService,
    SystemInfoService,
    ServerUpdatesService,
    SshSecurityService,
  ],
  exports: [MetricsSamplerService, ProcessesService, METRICS_REPOSITORY],
})
export class MonitoringModule {}
