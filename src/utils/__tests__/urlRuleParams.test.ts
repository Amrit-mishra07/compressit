import { describe, expect, it } from 'vitest';
import { parseImageQueryRule, parsePdfQueryTarget } from '../urlRuleParams';

describe('parseImageQueryRule', () => {
  it('parses a known preset id', () => {
    const parsed = parseImageQueryRule('?preset=ibps-po-photo');
    expect(parsed).not.toBeNull();
    expect(parsed?.preset?.id).toBe('ibps-po-photo');
    expect(parsed?.rule.widthPx).toBe(200);
    expect(parsed?.rule.heightPx).toBe(230);
    expect(parsed?.rule.minBytes).toBe(20 * 1024);
    expect(parsed?.rule.maxBytes).toBe(50 * 1000);
    expect(parsed?.rule.formats).toEqual(['jpeg']);
  });

  it('parses explicit max/min/dimensions/dpi/format/gray parameters', () => {
    const parsed = parseImageQueryRule('?max=50kb&min=20kb&w=200&h=230&dpi=200&format=jpg&gray=1');
    expect(parsed).not.toBeNull();
    expect(parsed?.preset).toBeUndefined();
    expect(parsed?.rule).toEqual({
      maxBytes: 50_000,
      minBytes: 20_480,
      widthPx: 200,
      heightPx: 230,
      dpi: 200,
      formats: ['jpeg'],
      grayscale: true,
    });
  });

  it('supports mb and bare numbers as kb', () => {
    expect(parseImageQueryRule('?max=1mb')?.rule.maxBytes).toBe(1_000_000);
    expect(parseImageQueryRule('?max=100')?.rule.maxBytes).toBe(100_000);
    expect(parseImageQueryRule('?max=50000b')?.rule.maxBytes).toBe(50_000);
  });

  it('ignores shared=1 handoff, unknown presets, and hostile/out-of-range values', () => {
    expect(parseImageQueryRule('?shared=1&max=50kb')).toBeNull();
    expect(parseImageQueryRule('?preset=nonexistent')).toBeNull();
    expect(parseImageQueryRule('?max=0kb')).toBeNull();
    expect(parseImageQueryRule('?max=999gb')).toBeNull();
    expect(parseImageQueryRule('?max=<script>alert(1)</script>')).toBeNull();
    expect(parseImageQueryRule('?max=50kb&w=999999&dpi=9999&format=avif')?.rule).toEqual({
      maxBytes: 50_000,
      formats: [],
    });
  });
});

describe('parsePdfQueryTarget', () => {
  it('parses kb, mb, and bare numeric limits', () => {
    expect(parsePdfQueryTarget('?max=500kb')).toEqual({
      maxBytes: 500_000,
      kbValue: 500,
      unit: 'kb',
    });
    expect(parsePdfQueryTarget('?max=1mb')).toEqual({
      maxBytes: 1_000_000,
      kbValue: 1000,
      unit: 'mb',
    });
    expect(parsePdfQueryTarget('?max=200')).toEqual({
      maxBytes: 200_000,
      kbValue: 200,
      unit: 'kb',
    });
  });

  it('ignores shared=1 and invalid/out-of-range limits', () => {
    expect(parsePdfQueryTarget('?shared=1&max=200kb')).toBeNull();
    expect(parsePdfQueryTarget('?max=1kb')).toBeNull();
    expect(parsePdfQueryTarget('?max=500mb')).toBeNull();
    expect(parsePdfQueryTarget('?max=abc')).toBeNull();
  });
});
