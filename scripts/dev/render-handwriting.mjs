// Local test bench: writes text with a handwriting SFF through the same
// layout and handwriting engine as production and saves the page as PNG.
//
//   npx tsc -p tsconfig.build.json
//   node scripts/dev/render-handwriting.mjs --sff font.sff.json --out page.png \
//     [--style cursive|print] [--text "..."] [--size-pt 14] [--grid]
//
// --grid writes on the notebook (A5, 5 mm cells) page the production uses.
//
// Nothing is stored: no database, no storage, no order.
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { DocumentNormalizer } from '../../dist/modules/compiler/document/document-normalizer.js';
import {
  HandwritingEngine,
  parseHandwritingAsset,
} from '../../dist/modules/compiler/handwriting/handwriting-engine.js';
import { assetSupportsCursive } from '../../dist/modules/compiler/handwriting/cursive.js';
import { PageLayoutEngine } from '../../dist/modules/compiler/layout/page-layout.engine.js';
import { renderPagePng } from '../../dist/modules/compiler/preview/png-page.renderer.js';
import { DEFAULT_COMPILER_CONFIGURATION } from '../../dist/modules/compiler/compiler-configuration.js';
import { PathOptimizer } from '../../dist/modules/compiler/toolpath/path-optimizer.js';
import { MEDIA_PAGE_GEOMETRY } from '../../dist/modules/document-processing/paper-size.js';
import { ToolpathGenerator } from '../../dist/modules/compiler/toolpath/toolpath-generator.js';

const DEFAULT_TEXT = [
  'Привет! Это образец моего нового почерка, написанный плоттером.',
  'Съешь же ещё этих мягких французских булок да выпей чаю.',
  'Широкая электрификация южных губерний даст мощный толчок подъёму сельского хозяйства.',
  'Бүгүн аба ырайы жакшы. 1234567890 — №5, 12+7=19.',
];

const { values } = parseArgs({
  options: {
    sff: { type: 'string' },
    out: { type: 'string' },
    style: { type: 'string', default: 'cursive' },
    text: { type: 'string', multiple: true },
    'size-pt': { type: 'string' },
    grid: { type: 'boolean', default: false },
    seed: { type: 'string', default: 'bench' },
    plain: { type: 'boolean', default: false },
    'dump-strokes': { type: 'string' },
  },
});
if (!values.sff || !values.out) {
  console.error('usage: --sff <font.sff.json> --out <page.png>');
  process.exit(2);
}

const escapeXml = (text) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const size =
  values['size-pt'] === undefined
    ? ''
    : `<w:rPr><w:sz w:val="${Math.round(Number(values['size-pt']) * 2)}"/></w:rPr>`;
const paragraphs = (values.text ?? DEFAULT_TEXT)
  .map(
    (line) =>
      `<w:p><w:r>${size}<w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`,
  )
  .join('');
const xml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}
<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="850" w:bottom="1134" w:left="1701"/></w:sectPr>
</w:body></w:document>`;
const validated = {
  parts: new Map([['word/document.xml', Buffer.from(xml)]]),
  entryCount: 1,
  uncompressedBytes: Buffer.byteLength(xml),
};

const asset = parseHandwritingAsset(
  JSON.parse(readFileSync(values.sff, 'utf8')),
);
const cursive = values.style === 'cursive' && assetSupportsCursive(asset);
const input = {
  schemaVersion: 1,
  compilationId: 'bench',
  orderId: 'bench',
  orderVersion: 1,
  sourceFileId: 'bench',
  sourceSha256: 'a'.repeat(64),
  documentAnalysisId: 'bench',
  documentAnalysisVersion: 1,
  parserVersion: 'bench',
  renderer: { name: 'bench', version: '1' },
  pageCount: 1,
  paperSizes: [],
  contentCategories: [
    'MAIN_TEXT',
    'HEADINGS',
    'LABELS',
    'EMPHASIS',
    'DRAWINGS',
  ],
  handwritingProfileId: 'bench',
  handwritingAsset: { id: 'bench', version: 1, sha256: 'b'.repeat(64) },
  toolsByCategory: {
    MAIN_TEXT: 'pen',
    HEADINGS: 'pen',
    LABELS: 'pen',
    EMPHASIS: 'pen',
    DRAWINGS: 'pen',
  },
  density: { glyphHeightMm: 5, letterSpacingMm: 0.6 },
  compilerConfiguration: { id: 'bench', version: 1, checksum: 'c'.repeat(64) },
  ...(values.grid ? { pageGeometry: MEDIA_PAGE_GEOMETRY.A5 } : {}),
  ...(cursive ? { writingStyle: 'CURSIVE' } : {}),
  createdAt: new Date(0).toISOString(),
};

const normalized = new DocumentNormalizer().normalize(
  validated,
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
  values.seed,
  { naturalVariation: !values.plain },
);
writeFileSync(
  values.out,
  renderPagePng(page, groups, {
    pxPerMm: 8,
    penWidthMm: 0.45,
    ...(values.grid ? { gridCellMm: 5 } : {}),
  }),
);
if (values['dump-strokes'])
  writeFileSync(
    values['dump-strokes'],
    JSON.stringify(
      groups.flatMap((group) =>
        group.strokes.map((stroke) => stroke.points.map((p) => [p.xMm, p.yMm])),
      ),
    ),
  );
const optimized = new PathOptimizer().optimize(
  groups,
  DEFAULT_COMPILER_CONFIGURATION.optimizer.operationBudget,
);
const toolpath = new ToolpathGenerator().generate(
  optimized.groups,
  1,
  optimized.idleBeforeMm,
  optimized.operations,
  DEFAULT_COMPILER_CONFIGURATION,
);
const words = page.glyphs.filter((glyph) => glyph.word?.index === 0).length;
console.log(
  JSON.stringify({
    words,
    penLifts: toolpath.statistics.penDownCount,
    liftsPerWord: +(
      toolpath.statistics.penDownCount / Math.max(1, words)
    ).toFixed(2),
    idleMm: Math.round(toolpath.statistics.idleDistanceAfterMm),
    out: values.out,
    cursive,
    strokes: groups.reduce((sum, group) => sum + group.strokes.length, 0),
    warnings: layout.warnings.map((warning) => warning.code),
  }),
);
