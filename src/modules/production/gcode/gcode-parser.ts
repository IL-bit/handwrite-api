import { Injectable } from '@nestjs/common';

export interface ParsedGCodeCommand {
  command: 'G0' | 'G1' | 'G21' | 'G90';
  x?: number;
  y?: number;
  z?: number;
  feed?: number;
  lineNumber: number;
}

const NUMBER_PATTERN = '-?(?:0|[1-9]\\d*)(?:\\.\\d+)?';
const WORD_PATTERN = new RegExp(`^([A-Z])(${NUMBER_PATTERN})$`);

@Injectable()
export class GCodeParser {
  parse(body: Buffer, decimalPlaces: number): ParsedGCodeCommand[] {
    const text = body.toString('ascii');
    if (!body.equals(Buffer.from(text, 'ascii')) || !text.endsWith('\n')) {
      throw new Error('INVALID_GCODE_ENCODING');
    }
    const lines = text.slice(0, -1).split('\n');
    if (lines.length === 0 || lines.some((line) => line.length === 0)) {
      throw new Error('INVALID_GCODE_LINE');
    }
    return lines.map((line, index) => {
      if (line.length > 160 || /[$;()]/.test(line)) {
        throw new Error('UNSUPPORTED_GCODE_COMMAND');
      }
      const words = line.split(' ');
      const command = words.shift();
      if (!['G0', 'G1', 'G21', 'G90'].includes(command ?? '')) {
        throw new Error('UNSUPPORTED_GCODE_COMMAND');
      }
      const parsed: ParsedGCodeCommand = {
        command: command as ParsedGCodeCommand['command'],
        lineNumber: index + 1,
      };
      for (const word of words) {
        const match = WORD_PATTERN.exec(word);
        if (match === null) throw new Error('INVALID_GCODE_WORD');
        const [, letter, literal] = match;
        if (literal === undefined || letter === undefined) {
          throw new Error('INVALID_GCODE_WORD');
        }
        const fraction = literal.split('.')[1];
        if ((fraction?.length ?? 0) > decimalPlaces) {
          throw new Error('GCODE_PRECISION_EXCEEDED');
        }
        const value = Number(literal);
        if (!Number.isFinite(value)) throw new Error('INVALID_GCODE_NUMBER');
        const key =
          letter === 'X'
            ? 'x'
            : letter === 'Y'
              ? 'y'
              : letter === 'Z'
                ? 'z'
                : letter === 'F'
                  ? 'feed'
                  : null;
        if (key === null || parsed[key] !== undefined) {
          throw new Error('UNSUPPORTED_GCODE_COMMAND');
        }
        parsed[key] = value;
      }
      if (
        (parsed.command === 'G21' || parsed.command === 'G90') &&
        words.length > 0
      ) {
        throw new Error('UNSUPPORTED_GCODE_COMMAND');
      }
      if (
        (parsed.command === 'G0' || parsed.command === 'G1') &&
        parsed.x === undefined &&
        parsed.y === undefined &&
        parsed.z === undefined
      ) {
        throw new Error('INVALID_GCODE_MOTION');
      }
      return parsed;
    });
  }
}
