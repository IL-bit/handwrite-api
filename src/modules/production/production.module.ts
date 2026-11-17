import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { CompilerModule } from '../compiler/compiler.module.js';
import { GCodeGenerator } from './gcode/gcode-generator.js';
import { GCodeParser } from './gcode/gcode-parser.js';
import { GCodeValidator } from './gcode/gcode-validator.js';
import { PlotterProfileService } from './plotter-profile.service.js';
import { ProductionApplicationService } from './production-application.service.js';
import { ProductionCompilerService } from './production-compiler.service.js';
import { ProductionOutboxWorker } from './production-outbox.worker.js';
import { ProductionQueueService } from './production-queue.service.js';
import { ProductionRunService } from './production-run.service.js';
import { WorkspaceValidator } from './workspace-validator.js';

@Module({
  imports: [DatabaseModule, StorageModule, CompilerModule],
  providers: [
    GCodeGenerator,
    GCodeParser,
    GCodeValidator,
    WorkspaceValidator,
    PlotterProfileService,
    ProductionApplicationService,
    ProductionCompilerService,
    ProductionQueueService,
    ProductionRunService,
    ProductionOutboxWorker,
  ],
  exports: [
    PlotterProfileService,
    ProductionApplicationService,
    ProductionCompilerService,
    ProductionQueueService,
    ProductionRunService,
    ProductionOutboxWorker,
  ],
})
export class ProductionModule {}
