import type { ToolpathCommand } from '../../compiler/compilation.types.js';
import { createTestPlotterProfile } from '../../../../test/fixtures/plotter-profile.js';
import { WorkspaceValidator } from '../workspace-validator.js';
import { GCodeGenerator, formatNumber } from './gcode-generator.js';
import { GCodeParser } from './gcode-parser.js';
import { GCodeValidator } from './gcode-validator.js';

describe('production G-code', () => {
  const profile = createTestPlotterProfile();
  const placement = profile.supportedMediaPlacements[0]!;
  const commands: ToolpathCommand[] = [
    {
      kind: 'MOVE_RAPID',
      pageNumber: 1,
      toolId: 'blue',
      point: { xMm: 10, yMm: 20 },
    },
    { kind: 'PEN_DOWN', pageNumber: 1, toolId: 'blue' },
    {
      kind: 'MOVE_DRAW',
      pageNumber: 1,
      toolId: 'blue',
      sourceId: 'stroke-1',
      point: { xMm: 30.125, yMm: 40.5 },
    },
    { kind: 'PEN_UP', pageNumber: 1, toolId: 'blue' },
  ];
  const generator = new GCodeGenerator();
  const parser = new GCodeParser();
  const validator = new GCodeValidator(parser, new WorkspaceValidator());

  it('generates deterministic golden GRBL lines and round-trips geometry', () => {
    const body = generator.generate(commands, profile);
    expect(body.toString('ascii')).toBe(
      [
        'G21',
        'G90',
        'G1 Z5 F120',
        'G0 X10 Y20',
        'G1 Z1 F120',
        'G1 X30.125 Y40.5 F600',
        'G1 Z5 F120',
        'G1 Z5 F120',
        '',
      ].join('\n'),
    );
    expect(generator.generate(commands, profile)).toEqual(body);
    expect(() =>
      validator.validate(
        body,
        profile,
        placement,
        [
          [
            { xMm: 10, yMm: 20 },
            { xMm: 30.125, yMm: 40.5 },
          ],
        ],
        100,
        10_000,
      ),
    ).not.toThrow();
  });

  it('normalizes negative zero and rejects settings, arcs and exponent notation', () => {
    expect(formatNumber(-0.0001, 3)).toBe('0');
    for (const unsafe of ['$100=80\n', 'G2 X1 Y1\n', 'G1 X1e2 Y1\n']) {
      expect(() => parser.parse(Buffer.from(unsafe), 3)).toThrow();
    }
  });

  it('never emits a command outside the profile allowlist', () => {
    const parsed = parser.parse(generator.generate(commands, profile), 3);
    expect(
      parsed.every((command) =>
        profile.gcode.allowedCommands.includes(command.command),
      ),
    ).toBe(true);
  });
});
