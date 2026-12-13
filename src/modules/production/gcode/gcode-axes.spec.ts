import { createHash } from 'node:crypto';
import {
  ArtifactValidator,
  type ProfileConfiguration,
} from '../../../../apps/plotter-agent/src/artifacts/validator.js';
import type { ToolpathCommand } from '../../compiler/compilation.types.js';
import {
  createNegativeYPlotterProfile,
  createTestPlotterProfile,
} from '../../../../test/fixtures/plotter-profile.js';
import { groupLayers, homePoint } from '../production-compiler.service.js';
import { reachableRectangle } from '../workspace-placement.js';
import { WorkspaceValidator } from '../workspace-validator.js';
import { GCodeGenerator } from './gcode-generator.js';
import { GCodeParser } from './gcode-parser.js';
import { GCodeValidator } from './gcode-validator.js';

describe('production G-code for an X+ / Y− plotter', () => {
  const profile = createNegativeYPlotterProfile();
  const placement = profile.supportedMediaPlacements[0]!;
  const sheetCommands: ToolpathCommand[] = [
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
  const validator = new GCodeValidator(
    new GCodeParser(),
    new WorkspaceValidator(),
  );

  it('emits negative Y that passes the backend and plotter-agent validators', () => {
    const [layer] = groupLayers(
      sheetCommands,
      placement,
      null,
      profile.axisDirections,
    );
    expect(layer).toBeDefined();
    const body = generator.generate(layer!.commands, profile);
    expect(body.toString('ascii')).toBe(
      [
        'G21',
        'G90',
        'G1 Z5 F120',
        'G0 X15 Y-20',
        'G1 Z1 F120',
        'G1 X35.125 Y-40.5 F600',
        'G1 Z5 F120',
        'G1 Z5 F120',
        '',
      ].join('\n'),
    );
    expect(() =>
      validator.validate(
        body,
        profile,
        placement,
        layer!.expectedDrawPoints,
        100,
        10_000,
      ),
    ).not.toThrow();
    expect(() =>
      new ArtifactValidator().validateNc(
        body,
        {
          kind: 'NC',
          pageNumber: 1,
          toolId: 'blue',
          sha256: createHash('sha256').update(body).digest('hex'),
          sizeBytes: body.length,
          lineCount: 8,
        },
        profile as unknown as ProfileConfiguration,
        placement,
      ),
    ).not.toThrow();
  });

  it('ends a sheet back home, at the reachable point nearest zero', () => {
    const [layer] = groupLayers(
      sheetCommands,
      placement,
      null,
      profile.axisDirections,
    );
    const home = homePoint(
      reachableRectangle(placement, profile.workspace, profile.axisDirections),
    );
    expect(home).toBeDefined();
    const body = generator.generate(layer!.commands, profile, home);
    const lines = body.toString('ascii').trimEnd().split('\n');
    expect(lines.at(-2)).toBe('G1 Z5 F120');
    expect(lines.at(-1)).toBe(`G0 X${home!.xMm} Y${home!.yMm}`);
    expect(() =>
      validator.validate(
        body,
        profile,
        placement,
        layer!.expectedDrawPoints,
        100,
        10_000,
      ),
    ).not.toThrow();
    expect(() =>
      new ArtifactValidator().validateNc(
        body,
        {
          kind: 'NC',
          pageNumber: 1,
          toolId: 'blue',
          sha256: createHash('sha256').update(body).digest('hex'),
          sizeBytes: body.length,
          lineCount: lines.length,
        },
        profile as unknown as ProfileConfiguration,
        placement,
      ),
    ).not.toThrow();
  });

  it('goes home to machine zero when zero is on the sheet', () => {
    expect(
      homePoint({ minXmm: 0, maxXmm: 195, minYmm: -278, maxYmm: 0 }),
    ).toEqual({ xMm: 0, yMm: 0 });
    expect(homePoint(null)).toBeUndefined();
  });

  it('keeps the legacy output for axisDirections.y = +1', () => {
    const legacy = createTestPlotterProfile();
    const [layer] = groupLayers(
      sheetCommands,
      legacy.supportedMediaPlacements[0]!,
      null,
      legacy.axisDirections,
    );
    expect(generator.generate(layer!.commands, legacy)).toEqual(
      generator.generate(sheetCommands, legacy),
    );
  });

  it('rejects sheet geometry emitted without the Y− transform', () => {
    const body = generator.generate(sheetCommands, profile);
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
    ).toThrow('WORKSPACE_OUT_OF_BOUNDS');
  });
});
