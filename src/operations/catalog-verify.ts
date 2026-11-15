import { NestFactory } from '@nestjs/core';
import { CatalogBootstrapService } from '../modules/catalog/catalog-bootstrap.service.js';
import { CatalogOperationsModule } from './catalog-operations.module.js';

const context = await NestFactory.createApplicationContext(
  CatalogOperationsModule,
  { logger: false },
);

try {
  const catalog = context.get(CatalogBootstrapService);
  await catalog.verify();
  const identity = catalog.releaseIdentity();
  process.stdout.write(
    `CATALOG_VERIFY_OK release=${identity.release} checksum=${identity.manifestChecksum.slice(0, 12)}\n`,
  );
} catch (error) {
  const code =
    error instanceof Error && /^[A-Z0-9_:,-]+$/u.test(error.message)
      ? error.message
      : 'CATALOG_VERIFY_FAILED';
  process.stderr.write(`${code}\n`);
  process.exitCode = 1;
} finally {
  await context.close();
}
