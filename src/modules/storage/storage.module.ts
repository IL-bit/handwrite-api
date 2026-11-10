import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/app.config.js';
import { MemoryStorageAdapter } from './adapters/memory-storage.adapter.js';
import { S3StorageAdapter } from './adapters/s3-storage.adapter.js';
import { STORAGE_PORT } from './storage.port.js';

@Module({
  providers: [
    MemoryStorageAdapter,
    S3StorageAdapter,
    {
      provide: STORAGE_PORT,
      inject: [ConfigService, MemoryStorageAdapter, S3StorageAdapter],
      useFactory: (
        config: ConfigService<EnvironmentVariables, true>,
        memory: MemoryStorageAdapter,
        s3: S3StorageAdapter,
      ) =>
        config.get('STORAGE_PROVIDER', { infer: true }) === 's3' ? s3 : memory,
    },
  ],
  exports: [STORAGE_PORT, MemoryStorageAdapter],
})
export class StorageModule {}
