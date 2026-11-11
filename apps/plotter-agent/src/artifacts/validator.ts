import { createHash } from 'node:crypto';

interface RectangleMm {
  minXmm: number;
  maxXmm: number;
  minYmm: number;
  maxYmm: number;
}

interface MediaPlacement {
  clampForbiddenZones: RectangleMm[];
}

interface ProfileConfiguration {
  schemaVersion: 1;
  units: 'MM';
  positioningMode: 'ABSOLUTE';
  workspace: {
    minXmm: number;
    maxXmm: number;
    minYmm: number;
    maxYmm: number;
    minZmm: number;
    maxZmm: number;
  };
  forbiddenZones: RectangleMm[];
  penControl: {
    upPositionMm: number;
    downPositionMm: number;
    feedMmPerMinute: number;
  };
  feeds: { drawMmPerMinute: number };
  axisLimits: { maxZFeedMmPerMinute: number };
  gcode: {
    decimalPlaces: number;
    allowedCommands: string[];
  };
}

interface ManifestArtifact {
  kind: 'NC';
  pageNumber: number;
  toolId: string;
  sha256: string;
  sizeBytes: number;
  lineCount: number;
}

interface ProductionManifest {
  schemaVersion: 1;
  manifestChecksum: string;
  plotterProfile: { id: string; version: number; checksum: string };
  operationSequence: Array<{
    sequenceNumber: number;
    pageNumber: number;
    toolId: string;
    artifactSha256: string;
  }>;
  mediaPlacement: MediaPlacement;
  artifacts: ManifestArtifact[];
  [key: string]: unknown;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256(body: Buffer | string): string {
  return createHash('sha256').update(body).digest('hex');
}

function pointInside(x: number, y: number, rectangle: RectangleMm): boolean {
  return (
    x >= rectangle.minXmm &&
    x <= rectangle.maxXmm &&
    y >= rectangle.minYmm &&
    y <= rectangle.maxYmm
  );
}

function segmentIntersectsRectangle(
  from: { x: number; y: number },
  to: { x: number; y: number },
  rectangle: RectangleMm,
): boolean {
  if (
    pointInside(from.x, from.y, rectangle) ||
    pointInside(to.x, to.y, rectangle)
  ) {
    return true;
  }
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  let minimum = 0;
  let maximum = 1;
  for (const [p, q] of [
    [-dx, from.x - rectangle.minXmm],
    [dx, rectangle.maxXmm - from.x],
    [-dy, from.y - rectangle.minYmm],
    [dy, rectangle.maxYmm - from.y],
  ] as Array<[number, number]>) {
    if (p === 0 && q < 0) return false;
    if (p === 0) continue;
    const ratio = q / p;
    if (p < 0) minimum = Math.max(minimum, ratio);
    else maximum = Math.min(maximum, ratio);
    if (minimum > maximum) return false;
  }
  return true;
}

export class ArtifactValidator {
  validateProfile(
    profile: ProfileConfiguration,
    expectedChecksum: string,
  ): void {
    if (
      profile.schemaVersion !== 1 ||
      profile.units !== 'MM' ||
      profile.positioningMode !== 'ABSOLUTE' ||
      !Array.isArray(profile.forbiddenZones) ||
      !Array.isArray(profile.gcode?.allowedCommands) ||
      profile.workspace === undefined ||
      profile.penControl === undefined ||
      profile.feeds === undefined ||
      profile.axisLimits === undefined ||
      sha256(stableJson(profile)) !== expectedChecksum
    ) {
      throw new Error('PROFILE_CHECKSUM_MISMATCH');
    }
  }

  validateManifest(
    body: Buffer,
    expectedFileChecksum: string,
    expectedProfile: { id: string; version: number; checksum: string },
  ): ProductionManifest {
    if (sha256(body) !== expectedFileChecksum) {
      throw new Error('MANIFEST_FILE_CHECKSUM_MISMATCH');
    }
    const manifest = JSON.parse(body.toString('utf8')) as ProductionManifest;
    if (
      manifest.schemaVersion !== 1 ||
      !Array.isArray(manifest.artifacts) ||
      !Array.isArray(manifest.operationSequence) ||
      manifest.mediaPlacement === null ||
      typeof manifest.mediaPlacement !== 'object' ||
      !Array.isArray(manifest.mediaPlacement.clampForbiddenZones) ||
      manifest.plotterProfile.id !== expectedProfile.id ||
      manifest.plotterProfile.version !== expectedProfile.version ||
      manifest.plotterProfile.checksum !== expectedProfile.checksum
    ) {
      throw new Error('INVALID_MANIFEST');
    }
    const { manifestChecksum, ...core } = manifest;
    if (sha256(stableJson(core)) !== manifestChecksum) {
      throw new Error('MANIFEST_SEMANTIC_CHECKSUM_MISMATCH');
    }
    if (
      manifest.operationSequence.length !== manifest.artifacts.length ||
      manifest.operationSequence.some((operation, index) => {
        const artifact = manifest.artifacts[index];
        return (
          artifact === undefined ||
          operation.sequenceNumber !== index + 1 ||
          operation.pageNumber !== artifact.pageNumber ||
          operation.toolId !== artifact.toolId ||
          operation.artifactSha256 !== artifact.sha256
        );
      })
    ) {
      throw new Error('INVALID_OPERATION_SEQUENCE');
    }
    return manifest;
  }

  validateNc(
    body: Buffer,
    artifact: ManifestArtifact,
    profile: ProfileConfiguration,
    placement: MediaPlacement,
  ): void {
    if (
      body.length !== artifact.sizeBytes ||
      sha256(body) !== artifact.sha256
    ) {
      throw new Error('ARTIFACT_CHECKSUM_MISMATCH');
    }
    const text = body.toString('ascii');
    if (!body.equals(Buffer.from(text, 'ascii')) || !text.endsWith('\n')) {
      throw new Error('INVALID_GCODE_ENCODING');
    }
    const lines = text.slice(0, -1).split('\n');
    if (lines.length !== artifact.lineCount) {
      throw new Error('GCODE_LINE_COUNT_MISMATCH');
    }
    let units = false;
    let absolute = false;
    let penDown = false;
    let current: { x: number; y: number } | null = null;
    for (const line of lines) {
      if (line.length === 0 || line.length > 160 || /[$;()eE]/.test(line)) {
        throw new Error('UNSUPPORTED_GCODE_COMMAND');
      }
      const words = line.split(' ');
      const command = words.shift();
      if (!command || !profile.gcode.allowedCommands.includes(command)) {
        throw new Error('UNSUPPORTED_GCODE_COMMAND');
      }
      if (command === 'G21') {
        if (words.length > 0) throw new Error('INVALID_GCODE_WORD');
        units = true;
        continue;
      }
      if (command === 'G90') {
        if (words.length > 0) throw new Error('INVALID_GCODE_WORD');
        absolute = true;
        continue;
      }
      if (!units || !absolute) throw new Error('GCODE_MODE_NOT_SET');
      const values = new Map<string, number>();
      for (const word of words) {
        const match = /^([XYZF])(-?(?:0|[1-9]\d*)(?:\.\d+)?)$/.exec(word);
        if (!match?.[1] || !match[2] || values.has(match[1])) {
          throw new Error('INVALID_GCODE_WORD');
        }
        if (
          (match[2].split('.')[1]?.length ?? 0) > profile.gcode.decimalPlaces
        ) {
          throw new Error('GCODE_PRECISION_EXCEEDED');
        }
        values.set(match[1], Number(match[2]));
      }
      const x = values.get('X');
      const y = values.get('Y');
      const z = values.get('Z');
      const feed = values.get('F');
      if (z !== undefined) {
        if (x !== undefined || y !== undefined || feed === undefined) {
          throw new Error('INVALID_Z_COMMAND');
        }
        if (
          z < profile.workspace.minZmm ||
          z > profile.workspace.maxZmm ||
          feed > profile.axisLimits.maxZFeedMmPerMinute ||
          feed !== profile.penControl.feedMmPerMinute
        ) {
          throw new Error('GCODE_Z_OUT_OF_RANGE');
        }
        if (z === profile.penControl.downPositionMm) penDown = true;
        else if (z === profile.penControl.upPositionMm) penDown = false;
        else throw new Error('UNKNOWN_PEN_POSITION');
        continue;
      }
      if (
        x === undefined ||
        y === undefined ||
        x < profile.workspace.minXmm ||
        x > profile.workspace.maxXmm ||
        y < profile.workspace.minYmm ||
        y > profile.workspace.maxYmm
      ) {
        throw new Error('WORKSPACE_OUT_OF_BOUNDS');
      }
      const next = { x, y };
      const forbidden = [
        ...profile.forbiddenZones,
        ...placement.clampForbiddenZones,
      ];
      if (
        forbidden.some((rectangle) =>
          current === null
            ? pointInside(next.x, next.y, rectangle)
            : segmentIntersectsRectangle(current, next, rectangle),
        )
      ) {
        throw new Error('FORBIDDEN_ZONE_INTERSECTION');
      }
      if (
        (command === 'G0' && (penDown || feed !== undefined)) ||
        (command === 'G1' &&
          (!penDown || feed !== profile.feeds.drawMmPerMinute))
      ) {
        throw new Error('INVALID_MOTION_STATE');
      }
      current = next;
    }
    if (penDown) throw new Error('FINAL_PEN_NOT_UP');
  }
}

export type { ManifestArtifact, ProductionManifest, ProfileConfiguration };
