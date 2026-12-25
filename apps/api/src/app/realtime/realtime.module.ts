import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DockerModule } from '../docker/docker.module';
import { LogsModule } from '../logs/logs.module';
import { MonitoringModule } from '../monitoring/monitoring.module';
import { SetupModule } from '../setup/setup.module';
import { LiveGateway } from './gateway/live.gateway';
import { LiveConnectionsService } from './services/live-connections.service';
import { LiveStreamsService } from './services/live-streams.service';

/**
 * The live socket (`<base>/api/v1/live`): push-only updates for the
 * dashboard, and streams for the pages that follow logs, container stats
 * or a job. Its route is added by configureApp through LiveGateway.
 */
@Module({
  imports: [AuthModule, MonitoringModule, LogsModule, DockerModule, SetupModule],
  providers: [LiveGateway, LiveConnectionsService, LiveStreamsService],
  exports: [LiveGateway],
})
export class RealtimeModule {}
