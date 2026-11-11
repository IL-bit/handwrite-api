import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { ProductionModule } from '../production/production.module.js';
import { DeviceCredentialGuard } from './device-credential.guard.js';
import { AgentRateLimitGuard } from './agent-rate-limit.guard.js';
import { PlotterGatewayAdminService } from './plotter-gateway-admin.service.js';
import { PlotterGatewayController } from './plotter-gateway.controller.js';
import { PlotterGatewayMaintenanceService } from './plotter-gateway-maintenance.service.js';
import { PlotterGatewayService } from './plotter-gateway.service.js';
import { PlotterTokenService } from './token.service.js';

@Module({
  imports: [DatabaseModule, StorageModule, ProductionModule],
  controllers: [PlotterGatewayController],
  providers: [
    PlotterTokenService,
    PlotterGatewayService,
    PlotterGatewayAdminService,
    DeviceCredentialGuard,
    AgentRateLimitGuard,
    PlotterGatewayMaintenanceService,
  ],
  exports: [PlotterGatewayAdminService],
})
export class PlotterGatewayModule {}
