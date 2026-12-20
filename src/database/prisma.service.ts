import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import type { EnvironmentVariables } from '../config/app.config.js';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  constructor(config: ConfigService<EnvironmentVariables, true>) {
    const adapter = new PrismaPg({
      connectionString: config.get('DATABASE_URL', { infer: true }),
    });

    super({
      adapter,
      log: ['warn', 'error'],
    });
  }

  private readonly beforeDisconnect: Array<() => Promise<void>> = [];

  /**
   * Work that must reach the database during shutdown (e.g. a worker handing
   * its job back). Nest may destroy this service before the worker, so the
   * worker cannot rely on its own shutdown hook.
   */
  registerBeforeDisconnect(callback: () => Promise<void>): void {
    this.beforeDisconnect.push(callback);
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.allSettled(
      this.beforeDisconnect.map((callback) => callback()),
    );
    await this.$disconnect();
  }
}
