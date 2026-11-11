import { NestFactory } from '@nestjs/core';
import { StorageReconciliationModule } from './storage-reconciliation.module.js';
import { StorageReconciliationService } from './storage-reconciliation.service.js';

const context = await NestFactory.createApplicationContext(
  StorageReconciliationModule,
  { logger: false },
);

try {
  const result = await context.get(StorageReconciliationService).dryRun();
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (
    result.missing.length > 0 ||
    result.sizeMismatch.length > 0 ||
    result.checksumMismatch.length > 0 ||
    result.unreadable.length > 0 ||
    result.orphanKeyHashes.length > 0
  ) {
    process.exitCode = 2;
  }
} finally {
  await context.close();
}
