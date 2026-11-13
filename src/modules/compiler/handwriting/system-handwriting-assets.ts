import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { HandwritingAsset } from '../compilation.types.js';
import { sha256, stableJson } from '../compiler-configuration.js';
import { parseHandwritingAsset } from './handwriting-engine.js';
import { SUPPORTED_HANDWRITING_CHARACTERS } from './prototype-handwriting.asset.js';

const MAX_SYSTEM_ASSET_BYTES = 5 * 1024 * 1024;

export type SystemHandwritingCode = 'INTER' | 'MONTSERRAT';

export interface SystemHandwritingRelease {
  code: SystemHandwritingCode;
  name: string;
  release: string;
  filename: string;
  sourceSha256: string;
}

export const SYSTEM_HANDWRITING_RELEASES: readonly SystemHandwritingRelease[] =
  [
    {
      code: 'INTER',
      name: 'Inter',
      release: '4.1-sff.1',
      filename: 'inter.sff.json',
      sourceSha256:
        '40d692fce188e4471e2b3cba937be967878f631ad3ebbbdcd587687c7ebe0c82',
    },
    {
      code: 'MONTSERRAT',
      name: 'Montserrat',
      release: '7.222-sff.1',
      filename: 'montserrat.sff.json',
      sourceSha256:
        '6eabd0fb8e3066b6155bac338ef5a6c35b9963ab3f39be7c67edc4a99d870699',
    },
  ];

const cache = new Map<
  SystemHandwritingCode,
  { asset: HandwritingAsset; checksum: string; release: string }
>();

export function loadSystemHandwritingAsset(code: SystemHandwritingCode): {
  asset: HandwritingAsset;
  checksum: string;
  release: string;
} {
  const cached = cache.get(code);
  if (cached !== undefined) return cached;
  const definition = SYSTEM_HANDWRITING_RELEASES.find(
    (candidate) => candidate.code === code,
  );
  if (definition === undefined) throw new Error('SYSTEM_FONT_UNKNOWN');
  const path = fileURLToPath(
    new URL(`./assets/${definition.filename}`, import.meta.url),
  );
  const body = readFileSync(path);
  if (body.byteLength > MAX_SYSTEM_ASSET_BYTES) {
    throw new Error('SYSTEM_FONT_ASSET_TOO_LARGE');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(body.toString('utf8')) as unknown;
  } catch {
    throw new Error('SYSTEM_FONT_ASSET_INVALID_JSON');
  }
  const asset = parseHandwritingAsset(raw);
  const sequences = asset.glyphs.map(({ unicodeSequence }) => unicodeSequence);
  if (
    sequences.length !== [...SUPPORTED_HANDWRITING_CHARACTERS].length ||
    sequences.join('') !== SUPPORTED_HANDWRITING_CHARACTERS
  ) {
    throw new Error('SYSTEM_FONT_GLYPH_SET_INVALID');
  }
  const loaded = {
    asset,
    checksum: sha256(stableJson(asset)),
    release: definition.release,
  };
  cache.set(code, loaded);
  return loaded;
}
