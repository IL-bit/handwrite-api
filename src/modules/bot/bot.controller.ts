import { timingSafeEqual } from 'node:crypto';
import {
  Body,
  Controller,
  Headers,
  HttpException,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/app.config.js';
import { TelegramTransport } from './telegram.transport.js';

const WEBHOOK_RATE_WINDOW_MS = 60_000;
const WEBHOOK_RATE_LIMIT = 600;

function secretsMatch(actual: string | undefined, expected: string): boolean {
  if (actual === undefined) {
    return false;
  }

  const actualBuffer = Buffer.from(actual);
  const expectedBuffer = Buffer.from(expected);

  return (
    actualBuffer.length === expectedBuffer.length &&
    timingSafeEqual(actualBuffer, expectedBuffer)
  );
}

@Controller('telegram')
export class BotController {
  private readonly webhookSecret?: string;
  private webhookWindowStartedAt = Date.now();
  private webhookRequestCount = 0;

  constructor(
    config: ConfigService<EnvironmentVariables, true>,
    private readonly transport: TelegramTransport,
  ) {
    this.webhookSecret = config.get('TELEGRAM_WEBHOOK_SECRET', { infer: true });
  }

  @Post('webhook')
  @HttpCode(200)
  async handleWebhook(
    @Headers('x-telegram-bot-api-secret-token') secret: string | undefined,
    @Body() update: unknown,
  ): Promise<{ ok: true }> {
    if (
      !this.transport.isWebhookEnabled() ||
      this.webhookSecret === undefined
    ) {
      throw new NotFoundException();
    }

    if (!secretsMatch(secret, this.webhookSecret)) {
      throw new UnauthorizedException();
    }

    if (this.isWebhookRateLimited()) {
      throw new HttpException(
        'Too many requests',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    await this.transport.handleWebhookUpdate(update);
    return { ok: true };
  }

  private isWebhookRateLimited(): boolean {
    const now = Date.now();

    if (now - this.webhookWindowStartedAt >= WEBHOOK_RATE_WINDOW_MS) {
      this.webhookWindowStartedAt = now;
      this.webhookRequestCount = 0;
    }

    this.webhookRequestCount += 1;
    return this.webhookRequestCount > WEBHOOK_RATE_LIMIT;
  }
}
