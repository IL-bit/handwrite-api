import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '../../generated/prisma/client.js';
import type { EnvironmentVariables } from '../../config/app.config.js';
import { PrismaService } from '../../database/prisma.service.js';

@Injectable()
export class PlotterGatewayMaintenanceService
  implements OnModuleInit, OnModuleDestroy
{
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  onModuleInit(): void {
    if (!this.config.get('PLOTTER_GATEWAY_ENABLED', { infer: true })) return;
    const interval =
      this.config.get('PLOTTER_AGENT_HEARTBEAT_INTERVAL_SECONDS', {
        infer: true,
      }) * 1_000;
    this.timer = setInterval(() => void this.markOffline(), interval);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer !== null) clearInterval(this.timer);
  }

  async markOffline(): Promise<void> {
    const threshold = this.config.get('PLOTTER_AGENT_OFFLINE_AFTER_SECONDS', {
      infer: true,
    });
    await this.prisma.$transaction(async (transaction) => {
      await transaction.$executeRaw(Prisma.sql`
        UPDATE "plotter_assignments" a
        SET "status" = 'RECONCILIATION_REQUIRED',
            "reconciliation_required_at" = COALESCE("reconciliation_required_at", NOW()),
            "updated_at" = NOW()
        FROM "plotter_devices" d
        WHERE d."id" = a."device_id"
          AND d."last_seen_at" < NOW() - (${threshold} * INTERVAL '1 second')
          AND a."execution_lock_at" IS NOT NULL
          AND a."status" IN ('START_AUTHORIZED', 'EXECUTING', 'PAUSED', 'AWAITING_OPERATOR', 'ARMED')
      `);
      await transaction.$executeRaw(Prisma.sql`
        UPDATE "plotter_devices"
        SET "last_state" = 'OFFLINE', "updated_at" = NOW()
        WHERE "last_seen_at" < NOW() - (${threshold} * INTERVAL '1 second')
          AND "last_state" <> 'OFFLINE'
      `);
    });
  }
}
