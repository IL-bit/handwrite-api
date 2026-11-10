import { Injectable } from '@nestjs/common';
import { CompilationError } from '../compilation-errors.js';
import type {
  CompilationEstimate,
  CompilationStatistics,
  CompilerConfiguration,
  Point,
  StrokeGroup,
  ToolpathCommand,
} from '../compilation.types.js';
import { distance, strokeLength } from './path-optimizer.js';

@Injectable()
export class ToolpathGenerator {
  generate(
    groups: StrokeGroup[],
    pageCount: number,
    idleBeforeMm: number,
    optimizationOperations: number,
    configuration: CompilerConfiguration,
  ): {
    commands: ToolpathCommand[];
    statistics: CompilationStatistics;
    estimate: CompilationEstimate;
  } {
    const commands: ToolpathCommand[] = [];
    let activePage = 0;
    let activeTool: string | null = null;
    let current: Point | null = null;
    let drawDistanceMm = 0;
    let idleDistanceAfterMm = 0;
    let strokeCount = 0;
    let pointCount = 0;
    let toolChangeCount = 0;

    for (const group of groups) {
      if (group.pageNumber !== activePage) {
        activePage = group.pageNumber;
        activeTool = null;
        current = null;
        commands.push({ kind: 'PAGE_BOUNDARY', pageNumber: activePage });
      }
      if (group.toolId !== activeTool) {
        if (activeTool !== null) toolChangeCount += 1;
        activeTool = group.toolId;
        commands.push({ kind: 'PAUSE_FOR_TOOL_CHANGE', toolId: activeTool });
      }
      for (const stroke of group.strokes) {
        const start = stroke.points[0];
        if (start === undefined || stroke.points.length < 2) {
          throw new CompilationError('INVALID_GEOMETRY');
        }
        if (current !== null) idleDistanceAfterMm += distance(current, start);
        commands.push({
          kind: 'MOVE_RAPID',
          point: start,
          pageNumber: activePage,
          toolId: activeTool,
        });
        commands.push({
          kind: 'PEN_DOWN',
          pageNumber: activePage,
          toolId: activeTool,
        });
        for (const point of stroke.points.slice(1)) {
          commands.push({
            kind: 'MOVE_DRAW',
            point,
            pageNumber: activePage,
            toolId: activeTool,
            sourceId: stroke.sourceId,
          });
        }
        commands.push({
          kind: 'PEN_UP',
          pageNumber: activePage,
          toolId: activeTool,
        });
        current = stroke.points.at(-1) ?? null;
        drawDistanceMm += strokeLength(stroke);
        strokeCount += 1;
        pointCount += stroke.points.length;
      }
    }
    const idleReductionMm = Math.max(0, idleBeforeMm - idleDistanceAfterMm);
    const statistics: CompilationStatistics = {
      strokeCount,
      pointCount,
      drawDistanceMm,
      idleDistanceBeforeMm: idleBeforeMm,
      idleDistanceAfterMm,
      idleReductionMm,
      idleReductionPercent:
        idleBeforeMm === 0 ? 0 : (idleReductionMm / idleBeforeMm) * 100,
      penDownCount: strokeCount,
      penUpCount: strokeCount,
      toolChangeCount,
      pageCount,
      optimizationOperations,
    };
    const simulation = configuration.simulation;
    const estimate: CompilationEstimate = {
      estimatedSeconds:
        drawDistanceMm / simulation.drawSpeedMmPerSecond +
        idleDistanceAfterMm / simulation.travelSpeedMmPerSecond +
        strokeCount * simulation.penLiftSeconds +
        toolChangeCount * simulation.toolChangeSeconds +
        pageCount * simulation.pageHandlingSeconds,
      confidence: 'UNCONFIRMED_SIMULATION',
      assumptions: [
        'Simulation speeds are not calibrated against production hardware',
        'Page handling and tool changes require operator confirmation',
      ],
    };
    this.validateStateMachine(commands);
    return { commands, statistics, estimate };
  }

  private validateStateMachine(commands: ToolpathCommand[]): void {
    let penDown = false;
    for (const command of commands) {
      if (command.kind === 'PEN_DOWN') {
        if (penDown) throw new CompilationError('INVALID_TOOLPATH_STATE');
        penDown = true;
      } else if (command.kind === 'PEN_UP') {
        if (!penDown) throw new CompilationError('INVALID_TOOLPATH_STATE');
        penDown = false;
      } else if (command.kind === 'MOVE_DRAW' && !penDown) {
        throw new CompilationError('INVALID_TOOLPATH_STATE');
      } else if (
        (command.kind === 'MOVE_RAPID' ||
          command.kind === 'PAUSE_FOR_TOOL_CHANGE' ||
          command.kind === 'PAGE_BOUNDARY') &&
        penDown
      ) {
        throw new CompilationError('INVALID_TOOLPATH_STATE');
      }
    }
    if (penDown) throw new CompilationError('INVALID_TOOLPATH_STATE');
  }
}
