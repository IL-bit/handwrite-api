import { BadRequestException, Injectable } from '@nestjs/common';
import { SUPPORTED_HANDWRITING_CHARACTERS } from '../compiler/handwriting/prototype-handwriting.asset.js';

const REQUIRED_TABLES = [
  'cmap',
  'glyf',
  'head',
  'hhea',
  'hmtx',
  'loca',
  'maxp',
];
const MAX_TABLES = 128;

export interface ValidatedTrueTypeFont {
  tableCount: number;
  glyphCount: number;
  missingGlyphs: string[];
}

@Injectable()
export class FontSourceAdapter {
  validateTtf(buffer: Buffer): ValidatedTrueTypeFont {
    if (buffer.length < 12 || buffer.readUInt32BE(0) !== 0x00010000) {
      throw new BadRequestException('Invalid TrueType signature');
    }
    const tableCount = buffer.readUInt16BE(4);
    if (tableCount < REQUIRED_TABLES.length || tableCount > MAX_TABLES) {
      throw new BadRequestException('Invalid TrueType table count');
    }
    const directoryEnd = 12 + tableCount * 16;
    if (directoryEnd > buffer.length) {
      throw new BadRequestException('Truncated TrueType directory');
    }
    const tables = new Map<string, { offset: number; length: number }>();
    for (let index = 0; index < tableCount; index += 1) {
      const entry = 12 + index * 16;
      const tag = buffer.toString('ascii', entry, entry + 4);
      const offset = buffer.readUInt32BE(entry + 8);
      const length = buffer.readUInt32BE(entry + 12);
      if (
        length === 0 ||
        offset < directoryEnd ||
        offset + length > buffer.length
      ) {
        throw new BadRequestException(`Invalid TrueType table ${tag}`);
      }
      tables.set(tag, { offset, length });
    }
    const missingTable = REQUIRED_TABLES.find((tag) => !tables.has(tag));
    if (missingTable !== undefined) {
      throw new BadRequestException(`Missing TrueType table ${missingTable}`);
    }
    const maxp = tables.get('maxp')!;
    if (maxp.length < 6) throw new BadRequestException('Invalid maxp table');
    const glyphCount = buffer.readUInt16BE(maxp.offset + 4);
    if (glyphCount < 2 || glyphCount > 65_535) {
      throw new BadRequestException('Invalid glyph count');
    }
    const head = tables.get('head')!;
    if (
      head.length < 54 ||
      buffer.readUInt32BE(head.offset + 12) !== 0x5f0f3cf5
    ) {
      throw new BadRequestException('Invalid head table');
    }
    const locationFormat = buffer.readInt16BE(head.offset + 50);
    if (locationFormat !== 0 && locationFormat !== 1) {
      throw new BadRequestException('Invalid glyph location format');
    }
    const loca = tables.get('loca')!;
    const requiredLocaLength =
      (glyphCount + 1) * (locationFormat === 0 ? 2 : 4);
    if (loca.length < requiredLocaLength) {
      throw new BadRequestException('Truncated loca table');
    }
    const hhea = tables.get('hhea')!;
    if (hhea.length < 36) throw new BadRequestException('Invalid hhea table');
    const horizontalMetrics = buffer.readUInt16BE(hhea.offset + 34);
    const hmtx = tables.get('hmtx')!;
    if (
      horizontalMetrics < 1 ||
      horizontalMetrics > glyphCount ||
      hmtx.length < horizontalMetrics * 4 + (glyphCount - horizontalMetrics) * 2
    ) {
      throw new BadRequestException('Invalid hmtx table');
    }
    const covered = this.coveredCodePoints(buffer, tables.get('cmap')!);
    const missingGlyphs = [...SUPPORTED_HANDWRITING_CHARACTERS].filter(
      (character) => !covered.has(character.codePointAt(0)!),
    );
    return { tableCount, glyphCount, missingGlyphs };
  }

  private coveredCodePoints(
    buffer: Buffer,
    cmap: { offset: number; length: number },
  ): Set<number> {
    if (cmap.length < 4) throw new BadRequestException('Invalid cmap table');
    const subtableCount = buffer.readUInt16BE(cmap.offset + 2);
    if (subtableCount < 1 || 4 + subtableCount * 8 > cmap.length) {
      throw new BadRequestException('Invalid cmap records');
    }
    const covered = new Set<number>();
    for (let index = 0; index < subtableCount; index += 1) {
      const record = cmap.offset + 4 + index * 8;
      const platform = buffer.readUInt16BE(record);
      const encoding = buffer.readUInt16BE(record + 2);
      const relativeOffset = buffer.readUInt32BE(record + 4);
      const offset = cmap.offset + relativeOffset;
      if (
        relativeOffset + 2 > cmap.length ||
        !(
          platform === 0 ||
          (platform === 3 && (encoding === 1 || encoding === 10))
        )
      ) {
        continue;
      }
      const format = buffer.readUInt16BE(offset);
      if (format === 4) this.readFormat4(buffer, offset, cmap, covered);
      if (format === 12) this.readFormat12(buffer, offset, cmap, covered);
    }
    if (covered.size === 0) {
      throw new BadRequestException('No supported Unicode cmap found');
    }
    return covered;
  }

  private readFormat4(
    buffer: Buffer,
    offset: number,
    cmap: { offset: number; length: number },
    covered: Set<number>,
  ): void {
    if (offset + 14 > cmap.offset + cmap.length) return;
    const length = buffer.readUInt16BE(offset + 2);
    const segmentCount = buffer.readUInt16BE(offset + 6) / 2;
    if (
      length < 16 ||
      segmentCount < 1 ||
      segmentCount > 4096 ||
      offset + length > cmap.offset + cmap.length
    ) {
      return;
    }
    const endCodes = offset + 14;
    const startCodes = endCodes + segmentCount * 2 + 2;
    const idDeltas = startCodes + segmentCount * 2;
    const idRangeOffsets = idDeltas + segmentCount * 2;
    for (let index = 0; index < segmentCount; index += 1) {
      const start = buffer.readUInt16BE(startCodes + index * 2);
      const end = buffer.readUInt16BE(endCodes + index * 2);
      const delta = buffer.readInt16BE(idDeltas + index * 2);
      const rangeOffset = buffer.readUInt16BE(idRangeOffsets + index * 2);
      if (start > end || end === 0xffff) continue;
      for (let codePoint = start; codePoint <= end; codePoint += 1) {
        let glyph = 0;
        if (rangeOffset === 0) {
          glyph = (codePoint + delta) & 0xffff;
        } else {
          const glyphOffset =
            idRangeOffsets + index * 2 + rangeOffset + (codePoint - start) * 2;
          if (glyphOffset + 2 > offset + length) continue;
          glyph = buffer.readUInt16BE(glyphOffset);
          if (glyph !== 0) glyph = (glyph + delta) & 0xffff;
        }
        if (glyph !== 0) covered.add(codePoint);
      }
    }
  }

  private readFormat12(
    buffer: Buffer,
    offset: number,
    cmap: { offset: number; length: number },
    covered: Set<number>,
  ): void {
    if (offset + 16 > cmap.offset + cmap.length) return;
    const length = buffer.readUInt32BE(offset + 4);
    const groups = buffer.readUInt32BE(offset + 12);
    if (
      length < 16 ||
      groups > 100_000 ||
      16 + groups * 12 > length ||
      offset + length > cmap.offset + cmap.length
    ) {
      return;
    }
    const required = new Set(
      [...SUPPORTED_HANDWRITING_CHARACTERS].map((character) =>
        character.codePointAt(0)!,
      ),
    );
    for (let index = 0; index < groups; index += 1) {
      const entry = offset + 16 + index * 12;
      const start = buffer.readUInt32BE(entry);
      const end = buffer.readUInt32BE(entry + 4);
      const startGlyph = buffer.readUInt32BE(entry + 8);
      if (start > end || end > 0x10ffff) continue;
      for (const codePoint of required) {
        if (
          codePoint >= start &&
          codePoint <= end &&
          startGlyph + codePoint - start !== 0
        ) {
          covered.add(codePoint);
        }
      }
    }
  }
}
