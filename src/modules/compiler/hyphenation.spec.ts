import type { ValidatedDocx } from '../document-processing/docx-validator.service.js';
import type { CompilationInput, LayoutGlyph } from './compilation.types.js';
import { DEFAULT_COMPILER_CONFIGURATION } from './compiler-configuration.js';
import { DocumentNormalizer } from './document/document-normalizer.js';
import { createPrototypeHandwritingAsset } from './handwriting/prototype-handwriting.asset.js';
import { hyphenationPoints, syllableBreaks } from './layout/hyphenation.js';
import { PageLayoutEngine } from './layout/page-layout.engine.js';

function hyphenate(word: string): string {
  const breaks = new Set(syllableBreaks(word));
  return [...word]
    .map((letter, index) => (breaks.has(index) ? `-${letter}` : letter))
    .join('');
}

describe('Russian and Kyrgyz hyphenation', () => {
  it('breaks words between syllables', () => {
    expect(hyphenate('мама')).toBe('ма-ма');
    expect(hyphenate('работа')).toBe('ра-бо-та');
    expect(hyphenate('кошка')).toBe('кош-ка');
    expect(hyphenate('молодец')).toBe('мо-ло-дец');
    expect(hyphenate('оптимизация')).toBe('оп-ти-ми-за-ция');
    expect(hyphenate('Бүгүн')).toBe('Бү-гүн');
    expect(hyphenate('мектепке')).toBe('мек-теп-ке');
  });

  it('keeps й, ь, ъ with the letter before and never leaves one letter', () => {
    expect(hyphenate('бойкий')).toBe('бой-кий');
    expect(hyphenate('только')).toBe('толь-ко');
    expect(hyphenate('подъезд')).toBe('подъ-езд');
    expect(hyphenate('окно')).toBe('ок-но');
    expect(hyphenate('яма')).toBe('яма');
    expect(hyphenate('ырайы')).toBe('ырайы');
  });

  it('hyphenates only Cyrillic words, past their punctuation', () => {
    expect(hyphenationPoints([...'«работа»,'])).toEqual([3, 5]);
    expect(hyphenationPoints([...'programming'])).toEqual([]);
    expect(hyphenationPoints([...'print(мама)'])).toEqual([]);
  });
});

function docx(text: string): ValidatedDocx {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1134" w:right="567" w:bottom="1134" w:left="1701"/>
    </w:sectPr>
  </w:body>
</w:document>`;
  return {
    parts: new Map([['word/document.xml', Buffer.from(xml)]]),
    entryCount: 3,
    uncompressedBytes: xml.length,
  };
}

function layoutOf(text: string) {
  const input: CompilationInput = {
    schemaVersion: 1,
    compilationId: 'compilation-1',
    orderId: 'order-1',
    orderVersion: 1,
    sourceFileId: 'source-1',
    sourceSha256: 'a'.repeat(64),
    documentAnalysisId: 'analysis-1',
    documentAnalysisVersion: 1,
    parserVersion: 'docx-normalizer-v2',
    renderer: { name: 'test', version: '1' },
    pageCount: 1,
    paperSizes: [],
    contentCategories: ['MAIN_TEXT'],
    handwritingProfileId: 'profile-1',
    handwritingAsset: { id: 'asset-1', version: 1, sha256: 'b'.repeat(64) },
    toolsByCategory: { MAIN_TEXT: 'tool-main' },
    density: { glyphHeightMm: 5, letterSpacingMm: 0.6 },
    compilerConfiguration: { id: 'config-1', version: 1, checksum: 'c' },
    createdAt: '2026-11-19T00:00:00.000Z',
  };
  return new PageLayoutEngine().layout(
    new DocumentNormalizer().normalize(docx(text), 'a'.repeat(64)),
    createPrototypeHandwritingAsset(),
    DEFAULT_COMPILER_CONFIGURATION,
    input,
    false,
  );
}

function lines(text: string): string[] {
  const layout = layoutOf(text);
  const byLine = new Map<string, LayoutGlyph[]>();
  for (const page of layout.pages)
    for (const glyph of page.glyphs) {
      const key = `${page.pageNumber}:${glyph.baselineYMm}`;
      byLine.set(key, [...(byLine.get(key) ?? []), glyph]);
    }
  return [...byLine.values()].map((glyphs) =>
    glyphs.map((glyph) => glyph.character).join(''),
  );
}

describe('line breaking', () => {
  it('hyphenates a long Russian word that would leave a wide gap', () => {
    // first words of different length: whatever the size of the letters,
    // some line ends with room for a syllable of the next long word
    const word = 'жизнедеятельность';
    let hyphenatedTotal = 0;
    for (const first of ['я', 'мы', 'опт', 'оптим', 'оптимиз']) {
      const result = lines(
        [first, ...Array.from({ length: 30 }, () => word)].join(' '),
      );
      const hyphenated = result.filter((line) => line.endsWith('-'));
      hyphenatedTotal += hyphenated.length;
      // every break is inside the word, at its start
      for (const line of hyphenated) {
        const tail = line.slice(line.lastIndexOf('ж'), -1);
        expect(word.startsWith(tail)).toBe(true);
        expect(tail.length).toBeLessThan(word.length);
      }
      // nothing is lost: the text reads the same without the breaks
      expect(result.join('').replaceAll('-', '')).toBe(
        `${first}${word.repeat(30)}`,
      );
    }
    expect(hyphenatedTotal).toBeGreaterThan(0);
  });

  it('moves a word whole when only a little of the line would stay empty', () => {
    let hyphenatedTotal = 0;
    for (const first of ['я', 'мы', 'опт', 'оптим', 'оптимиз']) {
      const result = lines(
        [first, ...Array.from({ length: 30 }, () => 'мама')].join(' '),
      );
      hyphenatedTotal += result.filter((line) => line.endsWith('-')).length;
    }
    expect(hyphenatedTotal).toBe(0);
  });

  it('moves English words and code to the next line whole', () => {
    const result = lines(
      Array.from({ length: 30 }, () => 'optimization').join(' '),
    );
    expect(result.length).toBeGreaterThan(1);
    expect(result.some((line) => line.includes('-'))).toBe(false);
    for (const line of result) expect(line.length % 12).toBe(0);
  });
});

describe('English contractions', () => {
  it('writes the letter after an apostrophe under its tail', () => {
    const asset = createPrototypeHandwritingAsset();
    const box = (character: string) =>
      asset.glyphs.find((glyph) => glyph.unicodeSequence === character)!
        .boundingBox;
    const ink = (glyph: LayoutGlyph) => {
      const scale = glyph.heightMm / asset.unitsPerEm;
      const { minX, maxX } = box(glyph.character);
      return {
        left: glyph.xMm + minX * scale,
        right: glyph.xMm + maxX * scale,
      };
    };
    const [i, plainM, , apostrophe, tuckedM] =
      layoutOf("Im I'm").pages[0]!.glyphs;
    expect(apostrophe!.character).toBe("'");
    // letters apart keep their gap; after an apostrophe the next letter
    // starts under it, not a whole letter gap after it («I'  m»)
    expect(ink(plainM!).left - ink(i!).right).toBeGreaterThan(0);
    expect(ink(tuckedM!).left).toBeLessThan(ink(apostrophe!).right);
    expect(ink(tuckedM!).left).toBeGreaterThan(ink(apostrophe!).left);
  });
});
