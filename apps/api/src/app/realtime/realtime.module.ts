import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MonitoringModule } from '../monitoring/monitoring.module';
import { LiveGateway } from './gateway/live.gateway';
import { LiveConnectionsService } from './services/live-connections.service';

/**
 * The live socket (`<base>/api/v1/live`): push-only updates for the
 * dashboard. Its route is added by configureApp through LiveGateway.
 */
@Module({
  imports: [AuthModule, MonitoringModule],
  providers: [LiveGateway, LiveConnectionsService],
  exports: [LiveGateway],
})
export class RealtimeModule {}
