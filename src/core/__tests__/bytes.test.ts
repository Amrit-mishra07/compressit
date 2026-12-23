import { describe, expect, it } from 'vitest';
import {
  computeTargetBand,
  formatBytes,
  isWithinRuleBytes,
  kbToMaxBytes,
  kbToMinBytes,
  percentSaved,
} from '../bytes.ts';

describe('bytes', () => {
  it('applies conservative KB ambiguity bounds', () => {
    expect(kbToMinBytes(20)).toBe(20 * 1024);
    expect(kbToMaxBytes(50)).toBe(50 * 1000);
    expect(kbToMinBytes(10.1)).toBe(Math.ceil(10.1 * 1024));
    expect(kbToMaxBytes(10.9)).toBe(10900);
    expect(kbToMinBytes(0)).toBe(0);
    expect(kbToMaxBytes(-5)).toBe(0);
  });

  it('computes 90-97% target band clamped to [minBytes, maxBytes]', () => {
    const band = computeTargetBand({
      minBytes: kbToMinBytes(20),
      maxBytes: kbToMaxBytes(50),
    });
    expect(band.kbWindowConflict).toBe(false);
    expect(band.targetMinBytes).toBe(45000);
    expect(band.targetMaxBytes).toBe(48500);
    expect(band.idealBytes).toBe(46750);

    // High minBytes clamps target band upward inside [minBytes, maxBytes]
    const tight = computeTargetBand({ minBytes: 49500, maxBytes: 50000 });
    expect(tight.kbWindowConflict).toBe(false);
    expect(tight.targetMinBytes).toBe(49500);
    expect(tight.targetMaxBytes).toBe(49500);
    expect(tight.idealBytes).toBe(49500);

    // Conflict when minBytes > maxBytes (e.g. 20-20 KB => 20480 > 20000)
    const conflict = computeTargetBand({
      minBytes: kbToMinBytes(20),
      maxBytes: kbToMaxBytes(20),
    });
    expect(conflict.kbWindowConflict).toBe(true);
    expect(conflict.minBytes).toBe(20480);
    expect(conflict.maxBytes).toBe(20000);
  });

  it('formats bytes using 1024-byte units', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(-10)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024)).toBe('1 KB');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(20 * 1024)).toBe('20 KB');
    expect(formatBytes(1024 * 1024)).toBe('1 MB');
    expect(formatBytes(1.5 * 1024 * 1024)).toBe('1.5 MB');
    expect(formatBytes(1.25 * 1024 * 1024)).toBe('1.25 MB');
    expect(formatBytes(12.34 * 1024 * 1024)).toBe('12.3 MB');
  });

  it('computes percentage saved with 1 decimal and no -0', () => {
    expect(percentSaved(1000, 250)).toBe(75);
    expect(percentSaved(1000, 666)).toBe(33.4);
    expect(percentSaved(1000, 1000)).toBe(0);
    expect(percentSaved(1000, 1100)).toBe(-10);
    expect(percentSaved(0, 100)).toBe(0);
  });

  it('checks byte rule membership inclusively', () => {
    const rule = { minBytes: 20480, maxBytes: 50000 };
    expect(isWithinRuleBytes(20479, rule)).toBe(false);
    expect(isWithinRuleBytes(20480, rule)).toBe(true);
    expect(isWithinRuleBytes(50000, rule)).toBe(true);
    expect(isWithinRuleBytes(50001, rule)).toBe(false);
    expect(isWithinRuleBytes(0, { maxBytes: 1000 })).toBe(true);
    expect(isWithinRuleBytes(-1, { maxBytes: 1000 })).toBe(false);
  });
});
