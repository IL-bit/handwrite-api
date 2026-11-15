import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validateEnvironment } from '../config/env.validation.js';
import { DatabaseModule } from '../database/database.module.js';
import { PrismaService } from '../database/prisma.service.js';
import { CatalogBootstrapService } from '../modules/catalog/catalog-bootstrap.service.js';
import { CompilerResourcesService } from '../modules/compiler/compiler-resources.service.js';
import { PricingConfigurationService } from '../modules/pricing/pricing-configuration.service.js';

/**
 * Minimal DI graph for the Railway Pre-Deploy commands (`catalog:release`,
 * `catalog:verify`).
 *
 * It deliberately does not import CompilerModule/CatalogModule: those pull in
 * background workers (document processing, compilation, handwriting) whose
 * `onApplicationBootstrap` hooks would start polling inside a pre-deploy
 * process, and CompilationWorkerService requires a PinoLogger that only the
 * HTTP application registers. Before this module existed the release command
 * failed during DI resolution and exited with code 1 without any output.
 *
 * CompilerResourcesService is exposed through a hook-less facade so that
 * `catalog:verify` stays strictly read-only (the real service repairs system
 * fonts in its own `onApplicationBootstrap`, which would mask font drift).
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnvironment,
    }),
    DatabaseModule,
  ],
  providers: [
    PricingConfigurationService,
    {
      provide: CompilerResourcesService,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) => {
        const resources = new CompilerResourcesService(prisma);
        return {
          ensureSystemResources: () => resources.ensureSystemResources(),
        };
      },
    },
    CatalogBootstrapService,
  ],
  exports: [CatalogBootstrapService],
})
export class CatalogOperationsModule {}
