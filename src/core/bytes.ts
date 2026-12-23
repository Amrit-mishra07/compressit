export interface ByteRuleLike {
  minBytes?: number;
  maxBytes: number;
}

export interface TargetBand {
  minBytes: number;
  maxBytes: number;
  targetMinBytes: number;
  targetMaxBytes: number;
  idealBytes: number;
  kbWindowConflict: boolean;
}

/**
 * Safety-first minimum bound: portals often treat "20 KB" as 20 * 1024 bytes.
 */
export function kbToMinBytes(minKb: number): number {
  if (!Number.isFinite(minKb) || minKb <= 0) return 0;
  return Math.ceil(minKb * 1024);
}

/**
 * Safety-first maximum bound: portals often treat "50 KB" as 50 * 1000 bytes.
 */
export function kbToMaxBytes(maxKb: number): number {
  if (!Number.isFinite(maxKb) || maxKb <= 0) return 0;
  return Math.floor(maxKb * 1000);
}

/**
 * Compute target byte window aiming for 90-97% of maxBytes, clamped to [minBytes, maxBytes].
 * Flags kbWindowConflict when minBytes > maxBytes.
 */
export function computeTargetBand(rule: ByteRuleLike): TargetBand {
  const minBytes = Math.max(0, Math.ceil(rule.minBytes ?? 0));
  const maxBytes = Math.max(0, Math.floor(rule.maxBytes));
  const kbWindowConflict = minBytes > maxBytes;

  if (kbWindowConflict) {
    return {
      minBytes,
      maxBytes,
      targetMinBytes: minBytes,
      targetMaxBytes: maxBytes,
      idealBytes: maxBytes,
      kbWindowConflict: true,
    };
  }

  const aimLow = Math.floor(maxBytes * 0.9);
  const aimHigh = Math.floor(maxBytes * 0.97);
  const targetMinBytes = Math.min(maxBytes, Math.max(minBytes, aimLow));
  const targetMaxBytes = Math.min(maxBytes, Math.max(targetMinBytes, aimHigh));
  const idealBytes = Math.floor((targetMinBytes + targetMaxBytes) / 2);

  return {
    minBytes,
    maxBytes,
    targetMinBytes,
    targetMaxBytes,
    idealBytes,
    kbWindowConflict: false,
  };
}

/**
 * Display bytes using binary units (1 KB = 1024 B, 1 MB = 1024 * 1024 B).
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return '0 B';
  const clamped = Math.max(0, Math.round(bytes));
  if (clamped < 1024) {
    return `${clamped} B`;
  }
  const kb = clamped / 1024;
  if (kb < 1024) {
    const rounded = Math.round(kb * 10) / 10;
    return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)} KB`;
  }
  const mb = kb / 1024;
  const rounded = mb < 10 ? Math.round(mb * 100) / 100 : Math.round(mb * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : String(rounded)} MB`;
}

/**
 * Percentage saved rounded to 1 decimal (negative if file grew).
 */
export function percentSaved(origBytes: number, newBytes: number): number {
  if (!Number.isFinite(origBytes) || !Number.isFinite(newBytes) || origBytes <= 0) {
    return 0;
  }
  const pct = ((origBytes - newBytes) / origBytes) * 100;
  const rounded = Math.round(pct * 10) / 10;
  return rounded === 0 ? 0 : rounded;
}

export function isWithinRuleBytes(bytes: number, rule: ByteRuleLike): boolean {
  if (!Number.isFinite(bytes) || bytes < 0) return false;
  const minBytes = rule.minBytes ?? 0;
  return bytes >= minBytes && bytes <= rule.maxBytes;
}
