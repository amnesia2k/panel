import { Module } from '@nestjs/common';
import { MetricsController } from './controllers/metrics.controller';
import { ProcessesController } from './controllers/processes.controller';
import { SystemController } from './controllers/system.controller';
import { LinuxSystemSource } from './providers/linux-system-source.provider';
import { SYSTEM_SOURCE } from './providers/system-source.interface';
import { METRICS_REPOSITORY } from './repositories/metrics.repository';
import { SqliteMetricsRepository } from './repositories/sqlite-metrics.repository';
import { MetricsHistoryService } from './services/metrics-history.service';
import { MetricsSamplerService } from './services/metrics-sampler.service';
import { ProcReaderService } from './services/proc-reader.service';
import { ProcessesService } from './services/processes.service';
import { SystemInfoService } from './services/system-info.service';

/**
 * Server monitoring (Phase 2): the metrics sampler, its history, the
 * process list and system facts. Reads /proc itself; only system.info goes
 * through the helper.
 */
@Module({
  controllers: [MetricsController, ProcessesController, SystemController],
  providers: [
    { provide: SYSTEM_SOURCE, useClass: LinuxSystemSource },
    { provide: METRICS_REPOSITORY, useClass: SqliteMetricsRepository },
    ProcReaderService,
    MetricsSamplerService,
    MetricsHistoryService,
    ProcessesService,
    SystemInfoService,
  ],
  exports: [MetricsSamplerService, ProcessesService],
})
export class MonitoringModule {}
