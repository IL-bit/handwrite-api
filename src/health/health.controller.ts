import { Controller, Get, HttpStatus, Inject, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Response } from 'express';
import type { EnvironmentVariables } from '../config/app.config.js';
import { PrismaService } from '../database/prisma.service.js';
import { CatalogReadinessService } from '../modules/catalog/catalog-readiness.service.js';
import { CatalogBootstrapService } from '../modules/catalog/catalog-bootstrap.service.js';
import {
  STORAGE_PORT,
  type StoragePort,
} from '../modules/storage/storage.port.js';

export const REQUIRED_MIGRATION = '20261114100000_order_creation_end_to_end';

interface ReadinessResponse {
  status: 'ok' | 'error';
  timestamp: string;
  database: 'up' | 'down';
  migrations: 'up' | 'down';
  storage: 'up' | 'down';
  catalog: 'up' | 'down';
  bootstrap: 'up' | 'down';
  libreoffice: 'up' | 'down';
  telegram: 'up' | 'down';
  workers: 'up' | 'down';
  handwriting: 'up' | 'down' | 'disabled';
}

const execFileAsync = promisify(execFile);

@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    private readonly catalog: CatalogReadinessService,
    private readonly bootstrap: CatalogBootstrapService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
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
      catalog: 'down',
      bootstrap: 'down',
      libreoffice: 'down',
      telegram: 'down',
      workers: 'down',
      handwriting: 'disabled',
    };

    try {
      await this.prisma.$queryRaw`SELECT 1`;
      result.database = 'up';
    } catch {
      return this.unavailable(response, result);
    }

    try {
      const migrations = await this.prisma.$queryRaw<
        Array<{ latest_applied: boolean; unfinished: bigint }>
      >`
        SELECT
          EXISTS (
            SELECT 1
            FROM "_prisma_migrations"
            WHERE "migration_name" = ${REQUIRED_MIGRATION}
              AND "finished_at" IS NOT NULL
              AND "rolled_back_at" IS NULL
          ) AS "latest_applied",
          COUNT(*) FILTER (
            WHERE "finished_at" IS NULL AND "rolled_back_at" IS NULL
          ) AS "unfinished"
        FROM "_prisma_migrations"
      `;
      if (
        migrations[0]?.latest_applied !== true ||
        migrations[0]?.unfinished !== 0n
      ) {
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

    try {
      const metadata = await this.prisma.systemMetadata.findUnique({
        where: { key: 'catalog-bootstrap' },
        select: { value: true },
      });
      const expectedBootstrap = this.bootstrap.releaseIdentity();
      if (
        metadata === null ||
        typeof metadata.value !== 'object' ||
        metadata.value === null ||
        Array.isArray(metadata.value) ||
        metadata.value.release !== expectedBootstrap.release ||
        metadata.value.manifestChecksum !==
          expectedBootstrap.manifestChecksum ||
        metadata.value.initialCatalogChecksum !==
          expectedBootstrap.initialCatalogChecksum
      ) {
        return this.unavailable(response, result);
      }
      result.bootstrap = 'up';

      const catalog = await this.catalog.check();
      if (!catalog.ready) return this.unavailable(response, result);
      result.catalog = 'up';
    } catch {
      return this.unavailable(response, result);
    }

    if (!this.telegramConfigured()) return this.unavailable(response, result);
    result.telegram = 'up';

    if (
      !this.config.get('COMPILER_WORKER_ENABLED', { infer: true }) ||
      !this.config.get('PRODUCTION_WORKER_ENABLED', { infer: true }) ||
      !this.config.get('ARCHIVE_WORKER_ENABLED', { infer: true })
    ) {
      return this.unavailable(response, result);
    }
    result.workers = 'up';

    try {
      await execFileAsync(
        this.config.get('LIBREOFFICE_PATH', { infer: true }),
        ['--version'],
        { timeout: 5_000, windowsHide: true, maxBuffer: 64 * 1024 },
      );
      result.libreoffice = 'up';
    } catch {
      return this.unavailable(response, result);
    }

    if (this.config.get('HANDWRITING_ENGINE_ENABLED', { infer: true })) {
      try {
        await execFileAsync(
          this.config.get('HANDWRITING_PYTHON_PATH', { infer: true }),
          [
            this.config.get('HANDWRITING_ENGINE_SCRIPT_PATH', { infer: true }),
            'health',
          ],
          { timeout: 5_000, windowsHide: true, maxBuffer: 64 * 1024 },
        );
        result.handwriting = 'up';
      } catch {
        result.handwriting = 'down';
        return this.unavailable(response, result);
      }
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

  private telegramConfigured(): boolean {
    if (!this.config.get('TELEGRAM_ENABLED', { infer: true })) return false;
    if (this.config.get('TELEGRAM_BOT_TOKEN', { infer: true }) === undefined) {
      return false;
    }
    if (this.config.get('TELEGRAM_TRANSPORT', { infer: true }) === 'polling') {
      return true;
    }
    return (
      this.config.get('TELEGRAM_WEBHOOK_URL', { infer: true }) !== undefined &&
      this.config.get('TELEGRAM_WEBHOOK_SECRET', { infer: true }) !== undefined
    );
  }
}
