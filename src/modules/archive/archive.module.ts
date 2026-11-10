import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { ArchiveApplicationService } from './archive-application.service.js';
import { ArchiveGeneratorService } from './archive-generator.service.js';
import { ArchiveWorkerService } from './archive-worker.service.js';

@Module({
  imports: [DatabaseModule, StorageModule],
  providers: [
    ArchiveApplicationService,
    ArchiveGeneratorService,
    ArchiveWorkerService,
  ],
  exports: [ArchiveApplicationService, ArchiveWorkerService],
})
export class ArchiveModule {}
