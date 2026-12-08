import { readFileSync } from 'node:fs';
import {
  BASE_HANDWRITING_CHARACTERS,
  CODE_HANDWRITING_CHARACTERS,
  MATH_HANDWRITING_CHARACTERS,
  SUPPORTED_HANDWRITING_CHARACTERS,
  requiredHandwritingCharacters,
} from './prototype-handwriting.asset.js';

describe('handwriting character sets', () => {
  it('covers all printable ASCII with the 5.0 code symbols', () => {
    const missing = Array.from({ length: 0x7f - 0x21 }, (_, index) =>
      String.fromCharCode(0x21 + index),
    ).filter(
      (character) => !SUPPORTED_HANDWRITING_CHARACTERS.includes(character),
    );

    expect(missing).toEqual([]);
    expect([...BASE_HANDWRITING_CHARACTERS]).toHaveLength(169);
    expect([...SUPPORTED_HANDWRITING_CHARACTERS]).toHaveLength(176);
    expect(new Set(SUPPORTED_HANDWRITING_CHARACTERS).size).toBe(176);
  });

  it('asks a client of a 7.0 / 7.1 blank for the math signs as well', () => {
    for (const version of [
      'HW-SFF-7.1',
      'HW-SFF-7.1-C',
      'HW-SFF-7.0',
      'HW-SFF-7.0-C',
    ]) {
      expect(requiredHandwritingCharacters(version)).toBe(
        SUPPORTED_HANDWRITING_CHARACTERS + MATH_HANDWRITING_CHARACTERS,
      );
    }
    expect([...MATH_HANDWRITING_CHARACTERS]).toHaveLength(44);
  });

  it('asks a client for the code symbols only from a 5.0+ template', () => {
    for (const version of ['HW-SFF-6.0', 'HW-SFF-5.0']) {
      expect(requiredHandwritingCharacters(version)).toBe(
        SUPPORTED_HANDWRITING_CHARACTERS,
      );
    }
    for (const version of ['HW-SFF-4.0', 'HW-SFF-3.1', null, undefined]) {
      expect(requiredHandwritingCharacters(version)).toBe(
        BASE_HANDWRITING_CHARACTERS,
      );
    }
  });

  it('matches the system font generator list', () => {
    const script = readFileSync(
      'scripts/generate-system-font-asset.py',
      'utf8',
    );
    const block = /SUPPORTED_CHARACTERS = \(([\s\S]*?)\n\)/u.exec(script)?.[1];
    const literals = [...(block ?? '').matchAll(/"((?:[^"\\]|\\.)*)"/gu)].map(
      ([, value]) => (value ?? '').replace(/\\(.)/gu, '$1'),
    );

    expect(literals.join('')).toBe(SUPPORTED_HANDWRITING_CHARACTERS);
  });

  it('matches the template grid of the handwriting engine', () => {
    const spec = readFileSync('handwriting-engine/template_spec.py', 'utf8');
    for (const character of CODE_HANDWRITING_CHARACTERS) {
      expect(spec).toContain(`"${character}"`);
    }
    // MATH_GROUPS: Greek letters as one string, the signs one by one
    expect(spec).toContain('"αβγδεθλμπρστφωΔΣΩΦ"');
    for (const character of MATH_HANDWRITING_CHARACTERS.slice(18)) {
      expect(spec).toContain(`"${character}"`);
    }
    expect(spec).toContain('TEMPLATE_VERSION = "HW-SFF-7.1"');
    expect(spec).toContain('SCRIPT_TEMPLATE_VERSION = "HW-SFF-7.1-C"');
    // the service hands out the version the engine generates
    expect(
      readFileSync(
        'src/modules/handwriting/automated-handwriting.service.ts',
        'utf8',
      ),
    ).toContain("const TEMPLATE_VERSION = 'HW-SFF-7.1';");
  });
});
