import { describe, expect, it } from 'vitest';
import { kbToMaxBytes, kbToMinBytes } from '../bytes.ts';
import { parseRequirementText } from '../parser.ts';

describe('parser', () => {
  it('parses classic IBPS-style requirement string', () => {
    const res = parseRequirementText('JPG, 200×230 px, 20–50 KB');
    expect(res.rule.formats).toEqual(['jpeg']);
    expect(res.rule.widthPx).toBe(200);
    expect(res.rule.heightPx).toBe(230);
    expect(res.rule.minKb).toBe(20);
    expect(res.rule.maxKb).toBe(50);
    expect(res.rule.minBytes).toBe(kbToMinBytes(20));
    expect(res.rule.maxBytes).toBe(kbToMaxBytes(50));
    expect(res.kbWindowConflict).toBe(false);
    expect(res.unparsedHints).toEqual([]);
  });

  it('parses single max limits, ranges, formats, background, grayscale, and DPI', () => {
    const under = parseRequirementText('under 100kb jpg/jpeg white background');
    expect(under.rule.formats).toEqual(['jpeg']);
    expect(under.rule.maxKb).toBe(100);
    expect(under.rule.maxBytes).toBe(100_000);
    expect(under.rule.background).toBe('#FFFFFF');

    const maxMb = parseRequirementText('max 2 MB, png or webp, black and white');
    expect(maxMb.rule.maxBytes).toBe(2_000_000);
    expect(maxMb.rule.formats).toEqual(['png', 'webp']);
    expect(maxMb.rule.grayscale).toBe(true);

    const between = parseRequirementText('between 10 and 20 KB, 200 dpi, grayscale');
    expect(between.rule.minBytes).toBe(kbToMinBytes(10));
    expect(between.rule.maxBytes).toBe(kbToMaxBytes(20));
    expect(between.rule.dpi).toBe(200);
    expect(between.rule.grayscale).toBe(true);
  });

  it('converts cm at DPI and flags ambiguous H x W order', () => {
    const cm = parseRequirementText('3.5 × 4.5 cm at 200 DPI');
    expect(cm.rule.dpi).toBe(200);
    expect(cm.rule.widthPx).toBe(Math.round((3.5 / 2.54) * 200));
    expect(cm.rule.heightPx).toBe(Math.round((4.5 / 2.54) * 200));

    const ambiguous = parseRequirementText('4.5cm x 3.5cm');
    expect(ambiguous.warnings.some((w) => w.code === 'rule-dimension-order-ambiguous')).toBe(true);

    const ibpsBoth = parseRequirementText('200 x 230 px, 4.5cm x 3.5cm');
    expect(ibpsBoth.rule.widthPx).toBe(200);
    expect(ibpsBoth.rule.heightPx).toBe(230);
    expect(ibpsBoth.warnings.some((w) => w.code === 'rule-dimension-order-ambiguous')).toBe(true);
  });

  it('flags kbWindowConflict when minBytes exceeds maxBytes', () => {
    const same = parseRequirementText('20–20 KB');
    expect(same.kbWindowConflict).toBe(true);
    expect(same.warnings.some((w) => w.code === 'rule-kb-window-conflict')).toBe(true);

    const inverted = parseRequirementText('50–20 KB');
    expect(inverted.kbWindowConflict).toBe(true);
  });

  it('preserves unparsed hints', () => {
    const res = parseRequirementText('JPG, under 50 KB, blue ink not allowed');
    expect(res.unparsedHints).toContain('blue ink not allowed');
  });
});
