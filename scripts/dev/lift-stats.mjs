import { readFileSync } from 'node:fs';
import { DocumentNormalizer } from '../../dist/modules/compiler/document/document-normalizer.js';
import {
  HandwritingEngine,
  parseHandwritingAsset,
} from '../../dist/modules/compiler/handwriting/handwriting-engine.js';
import { PageLayoutEngine } from '../../dist/modules/compiler/layout/page-layout.engine.js';
import { DEFAULT_COMPILER_CONFIGURATION } from '../../dist/modules/compiler/compiler-configuration.js';
import { PathOptimizer } from '../../dist/modules/compiler/toolpath/path-optimizer.js';
import { ToolpathGenerator } from '../../dist/modules/compiler/toolpath/toolpath-generator.js';
const [sff, textFile, seed = 'bench', plain] = process.argv.slice(2);
const lines = readFileSync(textFile, 'utf8').trim().split('\n');
const esc = (t) =>
  t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const xml = `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${lines.map((l) => `<w:p><w:r><w:t xml:space="preserve">${esc(l)}</w:t></w:r></w:p>`).join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="850" w:bottom="1134" w:left="1701"/></w:sectPr></w:body></w:document>`;
const asset = parseHandwritingAsset(JSON.parse(readFileSync(sff, 'utf8')));
const input = {
  schemaVersion: 1,
  compilationId: 'b',
  orderId: 'b',
  orderVersion: 1,
  sourceFileId: 'b',
  sourceSha256: 'a'.repeat(64),
  documentAnalysisId: 'b',
  documentAnalysisVersion: 1,
  parserVersion: 'b',
  renderer: { name: 'b', version: '1' },
  pageCount: 1,
  paperSizes: [],
  contentCategories: [
    'MAIN_TEXT',
    'HEADINGS',
    'LABELS',
    'EMPHASIS',
    'DRAWINGS',
  ],
  handwritingProfileId: 'b',
  handwritingAsset: { id: 'b', version: 1, sha256: 'b'.repeat(64) },
  toolsByCategory: {
    MAIN_TEXT: 'pen',
    HEADINGS: 'pen',
    LABELS: 'pen',
    EMPHASIS: 'pen',
    DRAWINGS: 'pen',
  },
  density: { glyphHeightMm: 5, letterSpacingMm: 0.6 },
  compilerConfiguration: { id: 'b', version: 1, checksum: 'c'.repeat(64) },
  writingStyle: 'CURSIVE',
  createdAt: new Date(0).toISOString(),
};
const normalized = new DocumentNormalizer().normalize(
  {
    parts: new Map([['word/document.xml', Buffer.from(xml)]]),
    entryCount: 1,
    uncompressedBytes: xml.length,
  },
  'a'.repeat(64),
);
const layout = new PageLayoutEngine().layout(
  normalized,
  asset,
  DEFAULT_COMPILER_CONFIGURATION,
  input,
  true,
);
const page = layout.pages[0];
const groups = new HandwritingEngine().vectorize(
  { ...layout, pages: [page] },
  asset,
  seed,
  { naturalVariation: plain !== 'plain' },
);
const opt = new PathOptimizer().optimize(
  groups,
  DEFAULT_COMPILER_CONFIGURATION.optimizer.operationBudget,
);
const tp = new ToolpathGenerator().generate(
  opt.groups,
  1,
  opt.idleBeforeMm,
  opt.operations,
  DEFAULT_COMPILER_CONFIGURATION,
);
const glyph = new Map(page.glyphs.map((g) => [g.id, g]));
const gid = (sid) => sid.replace(/:(connector|stroke:\d+|mark.*)$/, '');
let cat = {};
let pendingDown = false;
let prevSid = null;
const seen = new Set();
for (const c of tp.commands) {
  if (c.kind === 'PEN_DOWN') {
    pendingDown = true;
    continue;
  }
  if (c.kind === 'MOVE_DRAW' && pendingDown) {
    pendingDown = false;
    const sid = c.sourceId;
    const g = glyph.get(gid(sid));
    const ch = g?.character ?? '?';
    let k;
    if (!g) k = 'other:' + sid.split(':').slice(-2).join(':');
    else if (!/[а-яё]/i.test(ch)) k = 'non-cyrillic';
    else if (sid.endsWith(':connector')) k = 'join-starts-apart';
    else if (!seen.has(g.id))
      k =
        g.word?.index === 0
          ? 'word-start'
          : g.joinPrevious
            ? 'letter-after-join-apart'
            : 'letter-not-joined';
    else k = 'letter-own-piece';
    cat[k] = (cat[k] ?? 0) + 1;
  }
  if (c.kind === 'MOVE_DRAW' && c.sourceId) {
    const g = gid(c.sourceId);
    if (glyph.has(g)) seen.add(g);
  }
}
const letters = page.glyphs.filter((g) => /[а-яё]/i.test(g.character)).length;
const words = page.glyphs.filter((g) => g.word?.index === 0).length;
console.log(
  JSON.stringify({
    letters,
    words,
    penDowns: tp.statistics.penDownCount,
    perLetter: +(tp.statistics.penDownCount / letters).toFixed(2),
    cat,
  }),
);
