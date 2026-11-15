import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../config/app.config.js';
import { CatalogBootstrapService } from '../modules/catalog/catalog-bootstrap.service.js';
import { CatalogOperationsModule } from './catalog-operations.module.js';

const context = await NestFactory.createApplicationContext(
  CatalogOperationsModule,
  { logger: false },
);

try {
  const config = context.get(ConfigService<EnvironmentVariables, true>);
  const adminId = config.get('TELEGRAM_ADMIN_ID', { infer: true });
  if (adminId === undefined) throw new Error('TELEGRAM_ADMIN_ID_REQUIRED');
  const release = context.get(CatalogBootstrapService);
  const result = await release.reconcile(BigInt(adminId));
  await release.verify();
  const identity = release.releaseIdentity();
  process.stdout.write(
    `CATALOG_RELEASE_${result.changed ? 'APPLIED' : 'NOOP'} release=${identity.release} checksum=${identity.manifestChecksum.slice(0, 12)}\n`,
  );
} catch (error) {
  const code =
    error instanceof Error && /^[A-Z0-9_:,-]+$/u.test(error.message)
      ? error.message
      : 'CATALOG_RELEASE_FAILED';
  process.stderr.write(`${code}\n`);
  process.exitCode = 1;
} finally {
  await context.close();
}
