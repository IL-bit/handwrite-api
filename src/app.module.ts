import { randomUUID } from 'node:crypto';
import { Module, ValidationPipe } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { LoggerModule } from 'nestjs-pino';
import {
  LOGGER_REDACT_PATHS,
  type EnvironmentVariables,
} from './config/app.config.js';
import { validateEnvironment } from './config/env.validation.js';
import { GlobalExceptionFilter } from './common/errors/global-exception.filter.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './health/health.module.js';
import { BotModule } from './modules/bot/bot.module.js';
import { CatalogModule } from './modules/catalog/catalog.module.js';
import { PricingModule } from './modules/pricing/pricing.module.js';
import { InvoicesModule } from './modules/invoices/invoices.module.js';
import { PaymentsModule } from './modules/payments/payments.module.js';
import { CompilerModule } from './modules/compiler/compiler.module.js';
import { ProductionModule } from './modules/production/production.module.js';
import { ArchiveModule } from './modules/archive/archive.module.js';
import { DeliveryModule } from './modules/delivery/delivery.module.js';
import { PlotterGatewayModule } from './modules/plotter-gateway/plotter-gateway.module.js';
import { HandwritingModule } from './modules/handwriting/handwriting.module.js';
import { CatalogBootstrapModule } from './modules/catalog/catalog-bootstrap.module.js';

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnvironment,
    }),
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvironmentVariables, true>) => ({
        pinoHttp: {
          level: config.get('LOG_LEVEL', { infer: true }),
          redact: {
            paths: [...LOGGER_REDACT_PATHS],
            censor: '[REDACTED]',
          },
          genReqId(request, response) {
            const header = request.headers['x-request-id'];
            const requestId =
              typeof header === 'string' && REQUEST_ID_PATTERN.test(header)
                ? header
                : randomUUID();

            response.setHeader('x-request-id', requestId);
            return requestId;
          },
          autoLogging: {
            ignore: (request) =>
              request.url === '/health' ||
              request.url === '/health/live' ||
              request.url === '/health/ready',
          },
        },
      }),
    }),
    DatabaseModule,
    HealthModule,
    BotModule,
    CatalogModule,
    PricingModule,
    InvoicesModule,
    PaymentsModule,
    CompilerModule,
    ProductionModule,
    ArchiveModule,
    DeliveryModule,
    PlotterGatewayModule,
    HandwritingModule,
    CatalogBootstrapModule,
  ],
  providers: [
    {
      provide: APP_PIPE,
      useValue: new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    },
    {
      provide: APP_FILTER,
      useClass: GlobalExceptionFilter,
    },
  ],
})
export class AppModule {}
