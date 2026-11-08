import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import type { Response } from 'express';
import { PrismaService } from '../database/prisma.service.js';

interface HealthResponse {
  status: 'ok' | 'error';
  timestamp: string;
  database: 'up' | 'down';
}

@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async check(
    @Res({ passthrough: true }) response: Response,
  ): Promise<HealthResponse> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;

      return {
        status: 'ok',
        timestamp: new Date().toISOString(),
        database: 'up',
      };
    } catch {
      response.status(HttpStatus.SERVICE_UNAVAILABLE);

      return {
        status: 'error',
        timestamp: new Date().toISOString(),
        database: 'down',
      };
    }
  }
}
