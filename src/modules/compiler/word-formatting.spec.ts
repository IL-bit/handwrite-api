import { PNG } from 'pngjs';
import type { ValidatedDocx } from '../document-processing/docx-validator.service.js';
import { hasUnsafeExternalRelationship } from '../document-processing/docx-validator.service.js';
import type {
  NormalizedBlock,
  NormalizedDocument,
} from './compilation.types.js';
import { CompilationError } from './compilation-errors.js';
import { DocumentNormalizer } from './document/document-normalizer.js';
import { formatNumber } from './document/numbering.js';
import { previewNotes } from './preview/order-preview.service.js';

/**
 * Everyday Word formatting (the things a client does without thinking of
 * the plotter) must reach the sheet, simplified if needed — never fail a
 * paid order. See docs/architecture/docx-to-nc.md.
 */

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function docx(
  body: string,
  extra: Record<string, string | Buffer> = {},
  finalSection = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="567" w:bottom="1134" w:left="1701"/></w:sectPr>',
): ValidatedDocx {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="${W}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="wp" xmlns:a="a"><w:body>${body}${finalSection}</w:body></w:document>`;
  const parts = new Map<string, Buffer>([
    ['word/document.xml', Buffer.from(xml)],
  ]);
  for (const [name, content] of Object.entries(extra)) {
    parts.set(name, Buffer.isBuffer(content) ? content : Buffer.from(content));
  }
  return { parts, entryCount: 3, uncompressedBytes: xml.length };
}

function normalize(source: ValidatedDocx): NormalizedDocument {
  return new DocumentNormalizer().normalize(source, 'a'.repeat(64));
}

function texts(document: NormalizedDocument): string[] {
  return document.sections[0]!.blocks.flatMap((block: NormalizedBlock) =>
    'runs' in block ? [block.runs.map((run) => run.text).join('')] : [],
  );
}

function warningCodes(document: NormalizedDocument): string[] {
  return document.warnings.map((warning) => warning.code);
}

const p = (text: string, pPr = '', rPr = '') =>
  `<w:p>${pPr === '' ? '' : `<w:pPr>${pPr}</w:pPr>`}<w:r>${rPr === '' ? '' : `<w:rPr>${rPr}</w:rPr>`}<w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

describe('Word formatting on the sheet', () => {
  describe('fields', () => {
    it('writes the result Word shows and drops the field code', () => {
      const result = normalize(
        docx(
          '<w:p><w:r><w:t xml:space="preserve">Стр. </w:t></w:r>' +
            '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
            '<w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>' +
            '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
            '<w:r><w:t>5</w:t></w:r>' +
            '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
            '<w:p><w:fldSimple w:instr=" DATE "><w:r><w:t>01.12.2026</w:t></w:r></w:fldSimple></w:p>',
        ),
      );
      expect(texts(result)).toEqual(['Стр. 5', '01.12.2026']);
      expect(result.warnings).toContainEqual(
        expect.objectContaining({
          code: 'FIELDS_WRITTEN_AS_TEXT',
          parameters: { count: 2 },
        }),
      );
    });

    it('writes a table of contents (content control + nested fields) as its lines', () => {
      const tocLine = (title: string, page: string) =>
        '<w:p><w:hyperlink w:anchor="_Toc1"><w:r><w:t>' +
        title +
        '</w:t></w:r><w:r><w:tab/></w:r>' +
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
        '<w:r><w:instrText> PAGEREF _Toc1 \\h </w:instrText></w:r>' +
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
        `<w:r><w:t>${page}</w:t></w:r>` +
        '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:hyperlink></w:p>';
      const result = normalize(
        docx(
          '<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/></w:docPartObj></w:sdtPr><w:sdtContent>' +
            '<w:p><w:r><w:t>Содержание</w:t></w:r></w:p>' +
            '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> TOC \\o "1-3" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r></w:p>' +
            tocLine('Введение', '3') +
            tocLine('Глава 1', '5') +
            '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
            '</w:sdtContent></w:sdt>' +
            p('Текст'),
        ),
      );
      expect(texts(result).filter((text) => text.length > 0)).toEqual([
        'Содержание',
        'Введение    3',
        'Глава 1    5',
        'Текст',
      ]);
    });
  });

  it('writes the content of content controls, custom XML and smart tags', () => {
    const result = normalize(
      docx(
        '<w:sdt><w:sdtPr><w:alias w:val="Название"/></w:sdtPr><w:sdtContent>' +
          p('Реферат') +
          '</w:sdtContent></w:sdt>' +
          '<w:p><w:r><w:t xml:space="preserve">Студент: </w:t></w:r><w:sdt><w:sdtContent><w:r><w:t>Иванов</w:t></w:r></w:sdtContent></w:sdt></w:p>' +
          '<w:customXml w:element="x"><w:customXmlPr/>' +
          p('Город') +
          '</w:customXml>' +
          '<w:p><w:smartTag w:element="date"><w:r><w:t>2026</w:t></w:r></w:smartTag></w:p>',
      ),
    );
    expect(texts(result)).toEqual([
      'Реферат',
      'Студент: Иванов',
      'Город',
      '2026',
    ]);
  });

  it('ignores bookmarks, comment and permission ranges between paragraphs', () => {
    const result = normalize(
      docx(
        '<w:bookmarkStart w:id="0" w:name="_GoBack"/>' +
          p('А') +
          '<w:bookmarkEnd w:id="0"/><w:commentRangeStart w:id="1"/><w:permStart w:id="2"/>' +
          p('Б') +
          '<w:commentRangeEnd w:id="1"/><w:permEnd w:id="2"/><w:proofErr w:type="spellStart"/>',
      ),
    );
    expect(texts(result)).toEqual(['А', 'Б']);
  });

  it('still refuses an unknown element between paragraphs', () => {
    expect(() => normalize(docx('<w:unknownBlock/>' + p('А')))).toThrow(
      new CompilationError('UNSUPPORTED_BLOCK_ELEMENT'),
    );
  });

  describe('sections', () => {
    const section = (type?: string) =>
      `<w:sectPr>${type === undefined ? '' : `<w:type w:val="${type}"/>`}<w:pgSz w:w="11906" w:h="16838"/></w:sectPr>`;

    it('writes the whole document on the last section paper, a section break as a page break', () => {
      const result = normalize(
        docx(
          p('Титул', section()) +
            p('Глава', section('continuous')) +
            p('Конец'),
        ),
      );
      expect(result.sections).toHaveLength(1);
      expect(
        result.sections[0]!.blocks.map((block) =>
          block.kind === 'explicitPageBreak'
            ? '|'
            : texts({
                ...result,
                sections: [{ ...result.sections[0]!, blocks: [block] }],
              })[0],
        ),
      ).toEqual(['Титул', '|', 'Глава', 'Конец']);
      expect(result.warnings).toContainEqual(
        expect.objectContaining({
          code: 'SECTIONS_MERGED',
          parameters: { count: 3 },
        }),
      );
    });

    it('lays out a body without any w:sectPr on Word’s default page', () => {
      const result = normalize(docx(p('А'), {}, ''));
      expect(result.sections[0]!.paperSizeMm.width).toBeCloseTo(210, 0);
    });
  });

  it('leaves out hidden text', () => {
    const result = normalize(
      docx(
        '<w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>скрыто </w:t></w:r><w:r><w:t>видно</w:t></w:r>' +
          '<w:r><w:rPr><w:vanish w:val="0"/></w:rPr><w:t xml:space="preserve"> тоже</w:t></w:r></w:p>',
      ),
    );
    expect(texts(result)).toEqual(['видно тоже']);
  });

  describe('capitals («Все прописные»)', () => {
    const styles = `<w:styles xmlns:w="${W}">
      <w:style w:type="paragraph" w:styleId="a5"><w:name w:val="Title"/><w:rPr><w:caps/></w:rPr></w:style>
      <w:style w:type="character" w:styleId="a6"><w:rPr><w:smallCaps/></w:rPr></w:style>
    </w:styles>`;

    it('writes text in capitals when Word shows it so (direct, paragraph and character styles)', () => {
      const result = normalize(
        docx(
          p('введение', '', '<w:caps/>') +
            p('заключение', '<w:pStyle w:val="a5"/>') +
            p('список', '', '<w:rStyle w:val="a6"/>') +
            p('обычный', '<w:pStyle w:val="a5"/>', '<w:caps w:val="0"/>'),
          { 'word/styles.xml': styles },
        ),
      );
      expect(texts(result)).toEqual([
        'ВВЕДЕНИЕ',
        'ЗАКЛЮЧЕНИЕ',
        'СПИСОК',
        'обычный',
      ]);
    });
  });

  it('writes a non-breaking hyphen', () => {
    const result = normalize(
      docx(
        '<w:p><w:r><w:t>во</w:t><w:noBreakHyphen/><w:t>первых</w:t></w:r></w:p>',
      ),
    );
    expect(texts(result)).toEqual(['во‑первых']);
  });

  it('takes the alignment of the paragraph style (a centred title)', () => {
    const styles = `<w:styles xmlns:w="${W}">
      <w:style w:type="paragraph" w:styleId="1"><w:name w:val="heading 1"/><w:pPr><w:jc w:val="center"/></w:pPr></w:style>
      <w:style w:type="paragraph" w:styleId="2"><w:basedOn w:val="1"/></w:style>
    </w:styles>`;
    const result = normalize(
      docx(
        p('Глава', '<w:pStyle w:val="1"/>') +
          p('Раздел', '<w:pStyle w:val="2"/>') +
          p('Слева', '<w:pStyle w:val="1"/><w:jc w:val="left"/>'),
        { 'word/styles.xml': styles },
      ),
    );
    expect(
      result.sections[0]!.blocks.map((block) =>
        'runs' in block ? (block.alignment ?? 'left') : block.kind,
      ),
    ).toEqual(['center', 'center', 'left']);
  });

  describe('lists', () => {
    const numbering = `<w:numbering xmlns:w="${W}">
      <w:abstractNum w:abstractNumId="0">
        <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl>
        <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1.%2."/><w:pPr><w:ind w:left="1440" w:hanging="360"/></w:pPr></w:lvl>
      </w:abstractNum>
      <w:abstractNum w:abstractNumId="1">
        <w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val=""/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl>
      </w:abstractNum>
      <w:abstractNum w:abstractNumId="2">
        <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="russianLower"/><w:lvlText w:val="%1)"/><w:suff w:val="space"/></w:lvl>
      </w:abstractNum>
      <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
      <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
      <w:num w:numId="3"><w:abstractNumId w:val="2"/></w:num>
      <w:num w:numId="4"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="5"/></w:lvlOverride></w:num>
    </w:numbering>`;
    const styles = `<w:styles xmlns:w="${W}">
      <w:style w:type="paragraph" w:styleId="ListBullet"><w:pPr><w:numPr><w:numId w:val="2"/></w:numPr></w:pPr></w:style>
    </w:styles>`;
    const item = (text: string, numId: string, ilvl = 0, extra = '') =>
      p(
        text,
        `<w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr>${extra}`,
      );

    it('writes Word numbers and bullets before the items', () => {
      const result = normalize(
        docx(
          item('Цель', '1') +
            item('Задача', '1', 1) +
            item('Ещё задача', '1', 1) +
            item('Вывод', '1') +
            item('Подпункт', '1', 1) +
            item('Пункт', '2') +
            p('Пункт стиля', '<w:pStyle w:val="ListBullet"/>') +
            item('первое', '3') +
            item('второе', '3') +
            item('Пятый', '4') +
            item('Без номера', '0'),
          { 'word/numbering.xml': numbering, 'word/styles.xml': styles },
        ),
      );
      expect(texts(result)).toEqual([
        '1. Цель',
        '1.1. Задача',
        '1.2. Ещё задача',
        '2. Вывод',
        '2.1. Подпункт',
        '— Пункт',
        '— Пункт стиля',
        'а) первое',
        'б) второе',
        '5. Пятый',
        'Без номера',
      ]);
    });

    it('indents an item as its list level, the paragraph’s own indent wins', () => {
      const result = normalize(
        docx(
          item('А', '1') +
            item('Б', '1', 0, '<w:ind w:left="0" w:firstLine="0"/>'),
          { 'word/numbering.xml': numbering },
        ),
      );
      const indents = result.sections[0]!.blocks.map((block) =>
        'runs' in block ? block.indentMm : undefined,
      );
      expect(indents[0]!.leftMm).toBeCloseTo(720 / 56.6929133858, 2);
      expect(indents[0]!.firstLineMm).toBeCloseTo(-360 / 56.6929133858, 2);
      expect(indents[1]).toBeUndefined();
    });

    it('writes the item without a number when numbering.xml is absent', () => {
      expect(texts(normalize(docx(item('А', '1'))))).toEqual(['А']);
    });

    it('formats counters like Word', () => {
      expect(
        [
          ['decimal', 3],
          ['decimalZero', 3],
          ['lowerLetter', 28],
          ['upperRoman', 14],
          ['russianUpper', 2],
        ].map(([format, n]) => formatNumber(n as number, format as string)),
      ).toEqual(['3', '03', 'bb', 'XIV', 'Б']);
    });
  });

  describe('pictures the pen cannot read', () => {
    const rels = (target: string) =>
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${target}"/></Relationships>`;
    const drawing =
      '<w:p><w:r><w:t xml:space="preserve">До </w:t></w:r><w:r><w:drawing><wp:inline><wp:extent cx="360000" cy="360000"/><a:graphic><a:blip r:embed="rId9"/></a:graphic></wp:inline></w:drawing></w:r><w:r><w:t>после</w:t></w:r></w:p>';

    it('leaves out an EMF picture with a warning instead of failing the order', () => {
      const result = normalize(
        docx(drawing, {
          'word/_rels/document.xml.rels': rels('media/image1.emf'),
        }),
      );
      expect(texts(result)).toEqual(['До после']);
      expect(warningCodes(result)).toContain('UNREADABLE_PICTURES_SKIPPED');
    });

    it('leaves out a «.png» that is not a PNG', () => {
      const result = normalize(
        docx(drawing, {
          'word/_rels/document.xml.rels': rels('media/image1.png'),
          'word/media/image1.png': Buffer.from('GIF89a....'),
        }),
      );
      expect(warningCodes(result)).toContain('UNREADABLE_PICTURES_SKIPPED');
    });

    it('still draws a real PNG', () => {
      const png = new PNG({ width: 8, height: 8 });
      png.data.fill(0);
      const result = normalize(
        docx(drawing, {
          'word/_rels/document.xml.rels': rels('media/image1.png'),
          'word/media/image1.png': PNG.sync.write(png),
        }),
      );
      expect(result.sections[0]!.blocks.map((block) => block.kind)).toEqual([
        'paragraph',
        'picture',
        'paragraph',
      ]);
      expect(warningCodes(result)).not.toContain('UNREADABLE_PICTURES_SKIPPED');
    });
  });

  it('tells the client about every new simplification in the preview', () => {
    const notes = previewNotes([
      {
        code: 'UNREADABLE_PICTURES_SKIPPED',
        severity: 'WARNING',
        parameters: { count: 2 },
      },
      {
        code: 'FIELDS_WRITTEN_AS_TEXT',
        severity: 'WARNING',
        parameters: { count: 1 },
      },
      {
        code: 'SECTIONS_MERGED',
        severity: 'WARNING',
        parameters: { count: 2 },
      },
    ]);
    expect(notes).toHaveLength(3);
    expect(notes[0]).toContain('PNG или JPEG');
  });
});

describe('external relationships of a DOCX', () => {
  const rels = (...relationships: string[]) =>
    `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationships.join('')}</Relationships>`;

  it('allows hyperlinks (a URL in a reference list)', () => {
    expect(
      hasUnsafeExternalRelationship(
        rels(
          '<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.org/" TargetMode="External"/>',
          '<Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
        ),
      ),
    ).toBe(false);
  });

  it('refuses linked pictures and attached templates', () => {
    expect(
      hasUnsafeExternalRelationship(
        rels(
          '<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="http://example.org/a.png" TargetMode="External"/>',
        ),
      ),
    ).toBe(true);
    expect(
      hasUnsafeExternalRelationship(
        rels(
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/attachedTemplate" Target="file:///C:\\Templates\\Normal.dotm" TargetMode="External"/>',
        ),
      ),
    ).toBe(true);
  });
});
