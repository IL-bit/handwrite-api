import { Injectable } from '@nestjs/common';
import { CompilationError } from '../compilation-errors.js';
import type {
  CompilationInput,
  CompilerConfiguration,
  HandwritingAsset,
  LayoutGlyph,
  LayoutPage,
  NormalizedDocument,
  PageLayout,
  PageMarginsMm,
} from '../compilation.types.js';

function almostEqual(left: number, right: number): boolean {
  return Math.abs(left - right) <= 0.5;
}

/**
 * Document margins and the plotter's unreachable strips overlap: on each
 * side the larger one wins (document 30 mm vs clamps 22 mm → 30 mm, not 52).
 */
export function effectiveMarginsMm(
  document: PageMarginsMm,
  plotter: PageMarginsMm | undefined,
): PageMarginsMm {
  if (plotter === undefined) return document;
  return {
    top: Math.max(document.top, plotter.top),
    right: Math.max(document.right, plotter.right),
    bottom: Math.max(document.bottom, plotter.bottom),
    left: Math.max(document.left, plotter.left),
  };
}

@Injectable()
export class PageLayoutEngine {
  layout(
    document: NormalizedDocument,
    asset: HandwritingAsset,
    configuration: CompilerConfiguration,
    input: CompilationInput,
    allowA3: boolean,
  ): PageLayout {
    if (document.sections.length !== 1) {
      throw new CompilationError('UNSUPPORTED_MULTIPLE_SECTIONS');
    }
    const section = document.sections[0];
    if (section === undefined) throw new CompilationError('EMPTY_DOCUMENT');
    const paper = configuration.supportedPaperSizes.find(
      (candidate) =>
        (almostEqual(candidate.width, section.paperSizeMm.width) &&
          almostEqual(candidate.height, section.paperSizeMm.height)) ||
        (almostEqual(candidate.width, section.paperSizeMm.height) &&
          almostEqual(candidate.height, section.paperSizeMm.width)),
    );
    if (paper === undefined)
      throw new CompilationError('UNSUPPORTED_PAPER_SIZE');
    if (paper.name === 'A3' && !allowA3) {
      throw new CompilationError('A3_CONSENT_REQUIRED');
    }

    const glyphs = new Map(
      asset.glyphs.map((glyph) => [glyph.unicodeSequence, glyph]),
    );
    const pages: LayoutPage[] = [];
    const margins = effectiveMarginsMm(
      section.marginsMm,
      input.plotterMarginsMm,
    );
    if (
      margins.left + margins.right >= section.paperSizeMm.width ||
      margins.top + margins.bottom >= section.paperSizeMm.height
    ) {
      throw new CompilationError('INVALID_PAGE_MARGINS');
    }
    const bounds = {
      minX: margins.left,
      minY: margins.top,
      maxX: section.paperSizeMm.width - margins.right,
      maxY: section.paperSizeMm.height - margins.bottom,
    };
    const createPage = (): LayoutPage => {
      const page: LayoutPage = {
        pageNumber: pages.length + 1,
        sizeMm: section.paperSizeMm,
        printableBounds: bounds,
        glyphs: [],
      };
      pages.push(page);
      return page;
    };
    let page = createPage();
    let x = bounds.minX;
    let baselineY = bounds.minY + input.density.glyphHeightMm;
    let glyphIndex = 0;
    const newPage = () => {
      page = createPage();
      x = bounds.minX;
      baselineY = bounds.minY + input.density.glyphHeightMm;
    };
    const newLine = () => {
      x = bounds.minX;
      baselineY += configuration.layout.lineHeightMm;
      if (baselineY > bounds.maxY + 1e-9) newPage();
    };
    const advanceFor = (character: string): number => {
      if (character === ' ') return configuration.layout.wordSpacingMm;
      const glyph = glyphs.get(character);
      if (glyph === undefined) throw new CompilationError('MISSING_GLYPH');
      return (
        (glyph.advanceWidth / asset.unitsPerEm) * input.density.glyphHeightMm +
        input.density.letterSpacingMm
      );
    };

    for (const [blockIndex, block] of section.blocks.entries()) {
      if (block.kind === 'explicitPageBreak') {
        newPage();
        continue;
      }
      for (const run of block.runs) {
        const toolId = input.toolsByCategory[run.category];
        if (toolId === undefined) {
          throw new CompilationError(
            'MISSING_TOOL_MAPPING',
            run.sourceReference,
          );
        }
        const segments = run.text.split(/(\s+)/u);
        for (const segment of segments) {
          if (segment.length === 0) continue;
          if (segment.includes('\n')) {
            const lines = segment.split('\n');
            for (const [lineIndex, line] of lines.entries()) {
              for (const character of line)
                x += advanceFor(character === '\t' ? ' ' : character);
              if (lineIndex < lines.length - 1) newLine();
            }
            continue;
          }
          const characters = [...segment];
          const segmentWidth = characters.reduce(
            (sum, character) =>
              sum + advanceFor(character === '\t' ? ' ' : character),
            0,
          );
          if (
            segment.trim().length > 0 &&
            x > bounds.minX &&
            x + segmentWidth > bounds.maxX
          ) {
            newLine();
          }
          for (const originalCharacter of characters) {
            const character =
              originalCharacter === '\t' ? ' ' : originalCharacter;
            const advance = advanceFor(character);
            if (character !== ' ' && x + advance > bounds.maxX + 1e-9)
              newLine();
            if (character !== ' ') {
              glyphIndex += 1;
              const layoutGlyph: LayoutGlyph = {
                id: `glyph:${glyphIndex}`,
                character,
                xMm: x,
                baselineYMm: baselineY,
                heightMm: input.density.glyphHeightMm,
                category: run.category,
                toolId,
                dependencyKey: `block:${blockIndex + 1}`,
                sourceReference: run.sourceReference,
              };
              page.glyphs.push(layoutGlyph);
            }
            x += advance;
          }
        }
      }
      baselineY +=
        configuration.layout.lineHeightMm +
        (block.kind === 'heading'
          ? configuration.layout.headingSpacingMm
          : configuration.layout.paragraphSpacingMm);
      x = bounds.minX;
      if (baselineY > bounds.maxY + 1e-9) newPage();
    }

    return { schemaVersion: 1, pages, warnings: document.warnings };
  }
}
