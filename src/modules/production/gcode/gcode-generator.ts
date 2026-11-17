import { Injectable } from '@nestjs/common';
import type { ToolpathCommand } from '../../compiler/compilation.types.js';
import type { PlotterProfileConfiguration } from '../production.types.js';

export const GCODE_GENERATOR_VERSION = 'grbl-lines-v2';

function formatNumber(value: number, decimalPlaces: number): string {
  if (!Number.isFinite(value)) throw new Error('INVALID_GCODE_NUMBER');
  const rounded = Number(value.toFixed(decimalPlaces));
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

@Injectable()
export class GCodeGenerator {
  generate(
    commands: ToolpathCommand[],
    profile: PlotterProfileConfiguration,
  ): Buffer {
    const precision = profile.gcode.decimalPlaces;
    const number = (value: number) => formatNumber(value, precision);
    const lines: string[] = [...profile.gcode.startupSequence];
    let penDown = false;
    lines.push(
      `G1 Z${number(profile.penControl.upPositionMm)} F${number(profile.penControl.feedMmPerMinute)}`,
    );
    for (const command of commands) {
      switch (command.kind) {
        case 'PAGE_BOUNDARY':
        case 'PAUSE_FOR_TOOL_CHANGE':
          if (penDown) throw new Error('INVALID_TOOLPATH_STATE');
          break;
        case 'MOVE_RAPID':
          if (penDown) throw new Error('INVALID_TOOLPATH_STATE');
          lines.push(
            `G0 X${number(command.point.xMm)} Y${number(command.point.yMm)}`,
          );
          break;
        case 'PEN_DOWN':
          if (penDown) throw new Error('INVALID_TOOLPATH_STATE');
          lines.push(
            `G1 Z${number(profile.penControl.downPositionMm)} F${number(profile.penControl.feedMmPerMinute)}`,
          );
          penDown = true;
          break;
        case 'MOVE_DRAW':
          if (!penDown) throw new Error('INVALID_TOOLPATH_STATE');
          lines.push(
            `G1 X${number(command.point.xMm)} Y${number(command.point.yMm)} F${number(profile.feeds.drawMmPerMinute)}`,
          );
          break;
        case 'PEN_UP':
          if (!penDown) throw new Error('INVALID_TOOLPATH_STATE');
          lines.push(
            `G1 Z${number(profile.penControl.upPositionMm)} F${number(profile.penControl.feedMmPerMinute)}`,
          );
          penDown = false;
          break;
      }
    }
    if (penDown) throw new Error('INVALID_TOOLPATH_STATE');
    lines.push(
      `G1 Z${number(profile.penControl.upPositionMm)} F${number(profile.penControl.feedMmPerMinute)}`,
    );
    return Buffer.from(`${lines.join('\n')}\n`, 'ascii');
  }
}

export { formatNumber };
