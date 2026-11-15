import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../config/app.config.js';
import {
  CatalogBootstrapService,
  safeCatalogErrorCode,
} from '../modules/catalog/catalog-bootstrap.service.js';
import { CatalogOperationsModule } from './catalog-operations.module.js';

let context: INestApplicationContext | undefined;

try {
  context = await NestFactory.createApplicationContext(
    CatalogOperationsModule,
    { logger: false, abortOnError: false },
  );
} catch (error) {
  // Never print the raw message: it may contain connection strings.
  process.stderr.write(
    `CATALOG_RELEASE_BOOT_FAILED cause=${safeCatalogErrorCode(error, 'UNSAFE_MESSAGE')}\n`,
  );
  process.exit(1);
}

try {
  const config = context.get(ConfigService<EnvironmentVariables, true>);
  const adminId = config.get('TELEGRAM_ADMIN_ID', { infer: true });
  if (adminId === undefined) throw new Error('TELEGRAM_ADMIN_ID_REQUIRED');
  const release = context.get(CatalogBootstrapService);
  const result = await release.reconcile(BigInt(adminId));
  await release.verify();
  const identity = release.releaseIdentity();
  process.stdout.write(
    `CATALOG_RELEASE_${result.changed ? 'APPLIED' : 'NOOP'} release=${identity.release} checksum=${identity.manifestChecksum.slice(0, 12)} pricingVersion=${result.pricingVersion ?? 'none'}\n`,
  );
} catch (error) {
  const code = await context
    .get(CatalogBootstrapService)
    .recordFailure('deploy-release', error, 'CATALOG_RELEASE_FAILED');
  process.stderr.write(`${code}\n`);
  process.exitCode = 1;
} finally {
  await context.close();
}
