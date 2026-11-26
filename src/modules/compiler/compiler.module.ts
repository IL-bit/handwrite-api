import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { DocumentProcessingModule } from '../document-processing/document-processing.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { CompilationApplicationService } from './compilation-application.service.js';
import { CompilationWorkerService } from './compilation-worker.service.js';
import { DocumentNormalizer } from './document/document-normalizer.js';
import { HandwritingEngine } from './handwriting/handwriting-engine.js';
import { PageLayoutEngine } from './layout/page-layout.engine.js';
import { SvgPreviewGenerator } from './preview/svg-preview.generator.js';
import { OrderPreviewService } from './preview/order-preview.service.js';
import { PathOptimizer } from './toolpath/path-optimizer.js';
import { ToolpathGenerator } from './toolpath/toolpath-generator.js';
import { CompilerResourcesService } from './compiler-resources.service.js';
import { HandwritingModule } from '../handwriting/handwriting.module.js';

@Module({
  imports: [
    DatabaseModule,
    StorageModule,
    DocumentProcessingModule,
    HandwritingModule,
  ],
  providers: [
    CompilationApplicationService,
    CompilationWorkerService,
    DocumentNormalizer,
    PageLayoutEngine,
    HandwritingEngine,
    PathOptimizer,
    ToolpathGenerator,
    SvgPreviewGenerator,
    CompilerResourcesService,
    OrderPreviewService,
  ],
  exports: [
    CompilationApplicationService,
    CompilationWorkerService,
    CompilerResourcesService,
    OrderPreviewService,
  ],
})
export class CompilerModule {}
