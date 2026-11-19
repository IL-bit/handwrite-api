import type {
  CompilationEstimate,
  CompilationStatistics,
  ToolpathCommand,
} from '../compilation.types.js';

/**
 * `toolpath.json` schema 2: the same commands, stored compactly.
 *
 * Schema 1 wrote every pen move as its own object repeating page, tool and
 * source (~140 bytes a point), so a 12-page A5 order in «пропись» grew past
 * the artifact size limit. Here a run of draw moves of one stroke is one
 * entry with a flat coordinate list, ids live in tables, and coordinates
 * are rounded to a micrometre (far below the plotter's step).
 *
 * Entries (`t` = index into `tools`, `s` = index into `sources`):
 *   ['B', page]                      PAGE_BOUNDARY
 *   ['T', t]                         PAUSE_FOR_TOOL_CHANGE
 *   ['R', page, t, x, y]             MOVE_RAPID
 *   ['D', page, t]                   PEN_DOWN
 *   ['U', page, t]                   PEN_UP
 *   ['M', page, t, s, x1, y1, ...]   consecutive MOVE_DRAW
 */
export const TOOLPATH_ARTIFACT_SCHEMA_VERSION = 2;

export type ToolpathArtifactEntry = Array<string | number>;

export interface ToolpathArtifact {
  schemaVersion: 2;
  tools: string[];
  sources: string[];
  commands: ToolpathArtifactEntry[];
  statistics: CompilationStatistics;
  estimate: CompilationEstimate;
}

const MICROMETRE = 1000;
const coordinate = (value: number) =>
  Math.round(value * MICROMETRE) / MICROMETRE;

export function encodeToolpathArtifact(toolpath: {
  commands: ToolpathCommand[];
  statistics: CompilationStatistics;
  estimate: CompilationEstimate;
}): ToolpathArtifact {
  const tools: string[] = [];
  const sources: string[] = [];
  const toolIndex = new Map<string, number>();
  const sourceIndex = new Map<string, number>();
  const indexOf = (
    value: string,
    table: string[],
    index: Map<string, number>,
  ) => {
    let found = index.get(value);
    if (found === undefined) {
      found = table.length;
      table.push(value);
      index.set(value, found);
    }
    return found;
  };
  const tool = (id: string) => indexOf(id, tools, toolIndex);
  const source = (id: string) => indexOf(id, sources, sourceIndex);

  const entries: ToolpathArtifactEntry[] = [];
  let draw: ToolpathArtifactEntry | null = null;
  for (const command of toolpath.commands) {
    if (command.kind === 'MOVE_DRAW') {
      const t = tool(command.toolId);
      const s = source(command.sourceId);
      if (
        draw === null ||
        draw[1] !== command.pageNumber ||
        draw[2] !== t ||
        draw[3] !== s
      ) {
        draw = ['M', command.pageNumber, t, s];
        entries.push(draw);
      }
      draw.push(coordinate(command.point.xMm), coordinate(command.point.yMm));
      continue;
    }
    draw = null;
    switch (command.kind) {
      case 'PAGE_BOUNDARY':
        entries.push(['B', command.pageNumber]);
        break;
      case 'PAUSE_FOR_TOOL_CHANGE':
        entries.push(['T', tool(command.toolId)]);
        break;
      case 'MOVE_RAPID':
        entries.push([
          'R',
          command.pageNumber,
          tool(command.toolId),
          coordinate(command.point.xMm),
          coordinate(command.point.yMm),
        ]);
        break;
      case 'PEN_DOWN':
        entries.push(['D', command.pageNumber, tool(command.toolId)]);
        break;
      case 'PEN_UP':
        entries.push(['U', command.pageNumber, tool(command.toolId)]);
        break;
    }
  }
  return {
    schemaVersion: TOOLPATH_ARTIFACT_SCHEMA_VERSION,
    tools,
    sources,
    commands: entries,
    statistics: toolpath.statistics,
    estimate: toolpath.estimate,
  };
}

function invalid(): never {
  throw new Error('INVALID_TOOLPATH_ARTIFACT');
}

/** Commands of a schema 2 artifact; throws on any malformed entry. */
export function decodeToolpathArtifact(value: unknown): ToolpathCommand[] {
  if (typeof value !== 'object' || value === null) invalid();
  const artifact = value as Record<string, unknown>;
  const { tools, sources, commands } = artifact;
  if (
    artifact.schemaVersion !== TOOLPATH_ARTIFACT_SCHEMA_VERSION ||
    !Array.isArray(tools) ||
    !Array.isArray(sources) ||
    !Array.isArray(commands) ||
    !tools.every((tool) => typeof tool === 'string') ||
    !sources.every((source) => typeof source === 'string')
  ) {
    invalid();
  }
  const page = (entry: unknown[], at: number): number => {
    const candidate = entry[at];
    if (typeof candidate !== 'number' || !Number.isSafeInteger(candidate))
      invalid();
    return candidate;
  };
  const lookup = (table: string[], entry: unknown[], at: number): string => {
    const found = table[page(entry, at)];
    if (found === undefined) invalid();
    return found;
  };
  const number = (entry: unknown[], at: number): number => {
    const candidate = entry[at];
    if (typeof candidate !== 'number' || !Number.isFinite(candidate)) invalid();
    return candidate;
  };
  const result: ToolpathCommand[] = [];
  for (const entry of commands as unknown[]) {
    if (!Array.isArray(entry)) invalid();
    const length = (expected: number) => {
      if (entry.length !== expected) invalid();
    };
    switch (entry[0]) {
      case 'B':
        length(2);
        result.push({ kind: 'PAGE_BOUNDARY', pageNumber: page(entry, 1) });
        break;
      case 'T':
        length(2);
        result.push({
          kind: 'PAUSE_FOR_TOOL_CHANGE',
          toolId: lookup(tools, entry, 1),
        });
        break;
      case 'R':
        length(5);
        result.push({
          kind: 'MOVE_RAPID',
          pageNumber: page(entry, 1),
          toolId: lookup(tools, entry, 2),
          point: { xMm: number(entry, 3), yMm: number(entry, 4) },
        });
        break;
      case 'D':
      case 'U':
        length(3);
        result.push({
          kind: entry[0] === 'D' ? 'PEN_DOWN' : 'PEN_UP',
          pageNumber: page(entry, 1),
          toolId: lookup(tools, entry, 2),
        });
        break;
      case 'M': {
        if (entry.length < 6 || entry.length % 2 !== 0) invalid();
        const pageNumber = page(entry, 1);
        const toolId = lookup(tools, entry, 2);
        const sourceId = lookup(sources, entry, 3);
        for (let at = 4; at < entry.length; at += 2) {
          result.push({
            kind: 'MOVE_DRAW',
            pageNumber,
            toolId,
            sourceId,
            point: { xMm: number(entry, at), yMm: number(entry, at + 1) },
          });
        }
        break;
      }
      default:
        invalid();
    }
  }
  return result;
}
