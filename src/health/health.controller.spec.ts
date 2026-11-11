import type { Response } from 'express';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { jest } from '@jest/globals';
import type { PrismaService } from '../database/prisma.service.js';
import type { StoragePort } from '../modules/storage/storage.port.js';
import { HealthController, REQUIRED_MIGRATION } from './health.controller.js';

describe('HealthController', () => {
  it('tracks the latest committed migration for readiness', () => {
    const migrations = readdirSync(
      resolve(process.cwd(), 'prisma/migrations'),
      {
        withFileTypes: true,
      },
    )
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(REQUIRED_MIGRATION).toBe(migrations.at(-1));
  });

  it('returns 503-safe data when the database is unavailable', async () => {
    const prisma = {
      $queryRaw: jest.fn().mockRejectedValue(new Error('database host secret')),
    } as unknown as PrismaService;
    const response = {
      status: jest.fn(),
    } as unknown as Response;
    const storage = {
      checkHealth: jest.fn().mockResolvedValue(undefined),
    } as unknown as StoragePort;
    const controller = new HealthController(prisma, storage);

    await expect(controller.check(response)).resolves.toEqual({
      status: 'error',
      timestamp: expect.any(String),
      database: 'down',
      migrations: 'down',
      storage: 'down',
    });
    expect(response.status).toHaveBeenCalledWith(503);
  });

  it('returns liveness without checking dependencies', () => {
    const controller = new HealthController(
      {} as PrismaService,
      {} as StoragePort,
    );
    expect(controller.liveness()).toEqual({
      status: 'ok',
      timestamp: expect.any(String),
    });
  });
});
