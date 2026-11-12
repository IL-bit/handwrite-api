import { Controller, Get, HttpStatus, Inject, Res } from '@nestjs/common';
import type { Response } from 'express';
import { PrismaService } from '../database/prisma.service.js';
import {
  STORAGE_PORT,
  type StoragePort,
} from '../modules/storage/storage.port.js';

export const REQUIRED_MIGRATION =
  '20261112230000_custom_handwriting_and_catalog_readiness';

interface ReadinessResponse {
  status: 'ok' | 'error';
  timestamp: string;
  database: 'up' | 'down';
  migrations: 'up' | 'down';
  storage: 'up' | 'down';
}

@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
  ) {}

  @Get('live')
  liveness(): { status: 'ok'; timestamp: string } {
    return { status: 'ok', timestamp: new Date().toISOString() };
  }

  @Get()
  check(
    @Res({ passthrough: true }) response: Response,
  ): Promise<ReadinessResponse> {
    return this.readiness(response);
  }

  @Get('ready')
  async readiness(
    @Res({ passthrough: true }) response: Response,
  ): Promise<ReadinessResponse> {
    const result: ReadinessResponse = {
      status: 'ok',
      timestamp: new Date().toISOString(),
      database: 'down',
      migrations: 'down',
      storage: 'down',
    };

    try {
      await this.prisma.$queryRaw`SELECT 1`;
      result.database = 'up';
    } catch {
      return this.unavailable(response, result);
    }

    try {
      const migrations = await this.prisma.$queryRaw<
        Array<{ applied: boolean }>
      >`
        SELECT EXISTS (
          SELECT 1
          FROM "_prisma_migrations"
          WHERE "migration_name" = ${REQUIRED_MIGRATION}
            AND "finished_at" IS NOT NULL
            AND "rolled_back_at" IS NULL
        ) AS "applied"
      `;
      if (migrations[0]?.applied !== true) {
        return this.unavailable(response, result);
      }
      result.migrations = 'up';
    } catch {
      return this.unavailable(response, result);
    }

    try {
      await this.storage.checkHealth();
      result.storage = 'up';
    } catch {
      return this.unavailable(response, result);
    }

    return result;
  }

  private unavailable(
    response: Response,
    result: ReadinessResponse,
  ): ReadinessResponse {
    response.status(HttpStatus.SERVICE_UNAVAILABLE);
    result.status = 'error';
    return result;
  }
}
