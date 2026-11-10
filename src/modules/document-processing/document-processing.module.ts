import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { DocumentProcessingService } from './document-processing.service.js';
import { DocumentProcessingWorker } from './document-processing.worker.js';
import { DocxAnalyzerService } from './docx-analyzer.service.js';
import { DocxValidatorService } from './docx-validator.service.js';
import { DOCUMENT_RENDERER } from './renderer/document-renderer.port.js';
import { LibreOfficeDocumentRenderer } from './renderer/libreoffice-document-renderer.js';

@Module({
  imports: [DatabaseModule, StorageModule],
  providers: [
    DocumentProcessingService,
    DocumentProcessingWorker,
    DocxValidatorService,
    DocxAnalyzerService,
    LibreOfficeDocumentRenderer,
    {
      provide: DOCUMENT_RENDERER,
      useExisting: LibreOfficeDocumentRenderer,
    },
  ],
  exports: [
    DocumentProcessingService,
    DocumentProcessingWorker,
    DocxValidatorService,
  ],
})
export class DocumentProcessingModule {}
