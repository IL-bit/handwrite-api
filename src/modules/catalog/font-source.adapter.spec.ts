import { SUPPORTED_HANDWRITING_CHARACTERS } from '../compiler/handwriting/prototype-handwriting.asset.js';
import { FontSourceAdapter } from './font-source.adapter.js';

function syntheticTtf(excluded?: string): Buffer {
  const codePoints = [
    ...new Set(
      [...SUPPORTED_HANDWRITING_CHARACTERS]
        .filter((character) => character !== excluded)
        .map((character) => character.codePointAt(0)!),
    ),
  ].sort((left, right) => left - right);
  const cmap = Buffer.alloc(12 + 16 + codePoints.length * 12);
  cmap.writeUInt16BE(0, 0);
  cmap.writeUInt16BE(1, 2);
  cmap.writeUInt16BE(3, 4);
  cmap.writeUInt16BE(10, 6);
  cmap.writeUInt32BE(12, 8);
  cmap.writeUInt16BE(12, 12);
  cmap.writeUInt16BE(0, 14);
  cmap.writeUInt32BE(16 + codePoints.length * 12, 16);
  cmap.writeUInt32BE(0, 20);
  cmap.writeUInt32BE(codePoints.length, 24);
  codePoints.forEach((codePoint, index) => {
    const offset = 28 + index * 12;
    cmap.writeUInt32BE(codePoint, offset);
    cmap.writeUInt32BE(codePoint, offset + 4);
    cmap.writeUInt32BE(index + 1, offset + 8);
  });
  const maxp = Buffer.alloc(8);
  maxp.writeUInt32BE(0x00010000, 0);
  const glyphCount = codePoints.length + 1;
  maxp.writeUInt16BE(glyphCount, 4);
  const head = Buffer.alloc(54);
  head.writeUInt32BE(0x00010000, 0);
  head.writeUInt32BE(0x5f0f3cf5, 12);
  head.writeInt16BE(0, 50);
  const hhea = Buffer.alloc(36);
  hhea.writeUInt16BE(1, 34);
  const tables = new Map<string, Buffer>([
    ['cmap', cmap],
    ['glyf', Buffer.alloc(8, 1)],
    ['head', head],
    ['hhea', hhea],
    ['hmtx', Buffer.alloc(4 + (glyphCount - 1) * 2)],
    ['loca', Buffer.alloc((glyphCount + 1) * 2)],
    ['maxp', maxp],
  ]);
  const directoryEnd = 12 + tables.size * 16;
  const total =
    directoryEnd +
    [...tables.values()].reduce(
      (size, table) => size + Math.ceil(table.length / 4) * 4,
      0,
    );
  const font = Buffer.alloc(total);
  font.writeUInt32BE(0x00010000, 0);
  font.writeUInt16BE(tables.size, 4);
  let tableOffset = directoryEnd;
  [...tables.entries()].forEach(([tag, table], index) => {
    const entry = 12 + index * 16;
    font.write(tag, entry, 4, 'ascii');
    font.writeUInt32BE(tableOffset, entry + 8);
    font.writeUInt32BE(table.length, entry + 12);
    table.copy(font, tableOffset);
    tableOffset += Math.ceil(table.length / 4) * 4;
  });
  return font;
}

describe('FontSourceAdapter', () => {
  const adapter = new FontSourceAdapter();

  it('validates required tables and complete Unicode coverage', () => {
    expect(adapter.validateTtf(syntheticTtf())).toEqual(
      expect.objectContaining({
        tableCount: 7,
        missingGlyphs: [],
      }),
    );
  });

  it('reports a missing required glyph without treating TTF as ready', () => {
    expect(adapter.validateTtf(syntheticTtf('Ж')).missingGlyphs).toContain('Ж');
  });

  it('rejects a file without a TrueType signature', () => {
    expect(() => adapter.validateTtf(Buffer.from('not-a-font'))).toThrow(
      'Invalid TrueType signature',
    );
  });
});
