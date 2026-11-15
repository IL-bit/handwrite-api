import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';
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
    `CATALOG_VERIFY_BOOT_FAILED cause=${safeCatalogErrorCode(error, 'UNSAFE_MESSAGE')}\n`,
  );
  process.exit(1);
}

try {
  const catalog = context.get(CatalogBootstrapService);
  await catalog.verify();
  const identity = catalog.releaseIdentity();
  process.stdout.write(
    `CATALOG_VERIFY_OK release=${identity.release} checksum=${identity.manifestChecksum.slice(0, 12)}\n`,
  );
} catch (error) {
  const code = await context
    .get(CatalogBootstrapService)
    .recordFailure('deploy-verify', error, 'CATALOG_VERIFY_FAILED');
  process.stderr.write(`${code}\n`);
  process.exitCode = 1;
} finally {
  await context.close();
}
