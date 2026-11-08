import type { Response } from 'express';
import { jest } from '@jest/globals';
import type { PrismaService } from '../database/prisma.service.js';
import { HealthController } from './health.controller.js';

describe('HealthController', () => {
  it('returns 503-safe data when the database is unavailable', async () => {
    const prisma = {
      $queryRaw: jest.fn().mockRejectedValue(new Error('database host secret')),
    } as unknown as PrismaService;
    const response = {
      status: jest.fn(),
    } as unknown as Response;
    const controller = new HealthController(prisma);

    await expect(controller.check(response)).resolves.toEqual({
      status: 'error',
      timestamp: expect.any(String),
      database: 'down',
    });
    expect(response.status).toHaveBeenCalledWith(503);
  });
});
