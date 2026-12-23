import type { Diagnostic, ParsedRuleResult, SupportedFormat } from '../types/index.ts';
import { kbToMaxBytes, kbToMinBytes } from './bytes.ts';

function unitToKb(value: number, unit: string): number {
  const u = unit.toLowerCase();
  if (u === 'mb' || u === 'mbyte' || u === 'mbytes') {
    return value * 1024;
  }
  return value;
}

function maxUnitToBytes(value: number, unit: string): number {
  const u = unit.toLowerCase();
  if (u === 'mb' || u === 'mbyte' || u === 'mbytes') {
    return kbToMaxBytes(value * 1000);
  }
  return kbToMaxBytes(value);
}

function minUnitToBytes(value: number, unit: string): number {
  const u = unit.toLowerCase();
  if (u === 'mb' || u === 'mbyte' || u === 'mbytes') {
    return kbToMinBytes(value * 1024);
  }
  return kbToMinBytes(value);
}

function physicalToInches(value: number, unit: string): number {
  const u = unit.toLowerCase();
  if (u === 'mm') return value / 25.4;
  if (u === 'cm') return value / 2.54;
  return value; // in / inch / inches
}

function addFormat(list: SupportedFormat[], fmt: SupportedFormat): void {
  if (!list.includes(fmt)) list.push(fmt);
}

/**
 * Deterministic "Paste the requirement" rule parser (zero AI, zero English prose).
 */
export function parseRequirementText(rawInput: string): ParsedRuleResult {
  const rule: ParsedRuleResult['rule'] = {};
  const matchedClauses: string[] = [];
  const warnings: Diagnostic[] = [];
  let kbWindowConflict = false;

  // Replace matched spans with commas so leftover unparsed hints stay cleanly segmented.
  let remaining = rawInput;
  const consume = (matchText: string): void => {
    matchedClauses.push(matchText.trim());
    remaining = remaining.replace(matchText, ' , ');
  };

  // 1. Formats (match compound forms like jpg/jpeg first)
  const formats: SupportedFormat[] = [];
  const formatRegex =
    /\b(?:jpg\s*[/,&or]+\s*jpeg|jpeg\s*[/,&or]+\s*jpg|jpe?g|png|webp|pdf)\b/gi;
  let fmtMatch: RegExpExecArray | null;
  const fmtSpans: string[] = [];
  while ((fmtMatch = formatRegex.exec(rawInput)) !== null) {
    const token = fmtMatch[0];
    const lower = token.toLowerCase();
    fmtSpans.push(token);
    if (lower.includes('jpg') || lower.includes('jpeg')) addFormat(formats, 'jpeg');
    if (lower.includes('png')) addFormat(formats, 'png');
    if (lower.includes('webp')) addFormat(formats, 'webp');
    if (lower.includes('pdf')) addFormat(formats, 'pdf');
  }
  for (const span of fmtSpans) consume(span);
  if (formats.length > 0) {
    rule.formats = formats;
  }

  // 2. DPI / PPI
  const dpiRegex = /(?:(?:min(?:imum)?|at\s+least|>=?)\s*)?(\d{2,4})\s*(?:dpi|ppi)\b/i;
  const dpiMatch = dpiRegex.exec(remaining);
  if (dpiMatch) {
    const dpiVal = Number(dpiMatch[1]);
    if (Number.isFinite(dpiVal) && dpiVal > 0) {
      rule.dpi = Math.round(dpiVal);
      consume(dpiMatch[0]);
    }
  }

  // 3. Explicit pixel dimensions (e.g. "200×230 px", "140 x 60 pixels")
  let pxW: number | undefined;
  let pxH: number | undefined;
  const pxDimRegex =
    /(\d{2,5})\s*(?:px|pixels?)?\s*[×xX*]\s*(\d{2,5})\s*(?:px|pixels?)\b/i;
  const pxMatch = pxDimRegex.exec(remaining);
  if (pxMatch) {
    pxW = Math.round(Number(pxMatch[1]));
    pxH = Math.round(Number(pxMatch[2]));
    rule.widthPx = pxW;
    rule.heightPx = pxH;
    consume(pxMatch[0]);
  }

  // 4. Physical dimensions (e.g. "3.5 × 4.5 cm", "4.5cm x 3.5cm", "35 x 45 mm")
  let physFirst: number | undefined;
  let physSecond: number | undefined;
  let physUnit: string | undefined;
  let physAlreadyFlagged = false;
  const physDimRegex =
    /(\d+(?:\.\d+)?)\s*(cm|mm|in(?:ch(?:es)?)?)?\s*[×xX*]\s*(\d+(?:\.\d+)?)\s*(cm|mm|in(?:ch(?:es)?)?)\b/i;
  const physMatch = physDimRegex.exec(remaining);
  if (physMatch) {
    const a = Number(physMatch[1]);
    const unitA = physMatch[2];
    const b = Number(physMatch[3]);
    const unitB = physMatch[4] ?? 'cm';
    const unit = (unitA ?? unitB).toLowerCase();

    if (Number.isFinite(a) && Number.isFinite(b) && a > 0 && b > 0) {
      physFirst = a;
      physSecond = b;
      physUnit = unit.startsWith('in') ? 'in' : unit;
      consume(physMatch[0]);

      if (rule.widthPx === undefined && rule.heightPx === undefined && rule.dpi !== undefined) {
        rule.widthPx = Math.round(physicalToInches(a, physUnit) * rule.dpi);
        rule.heightPx = Math.round(physicalToInches(b, physUnit) * rule.dpi);
      }

      // Flag potential H×W vs W×H order ambiguity when sides differ
      // (especially tall-first like "4.5cm x 3.5cm" when portrait photo is 200x230 px).
      const hasExplicitLabel = /\b(height|width|h\s*[:×x]|w\s*[:×x])\b/i.test(rawInput);
      if (a !== b && !hasExplicitLabel && a > b) {
        physAlreadyFlagged = true;
        warnings.push({
          code: 'rule-dimension-order-ambiguous',
          severity: 'warn',
          params: { first: a, second: b, unit: physUnit },
        });
      }
    }
  }

  // If both px and physical dimensions were given and their aspect ratios are transposed, warn
  if (
    !physAlreadyFlagged &&
    pxW !== undefined &&
    pxH !== undefined &&
    physFirst !== undefined &&
    physSecond !== undefined &&
    physFirst !== physSecond &&
    pxW !== pxH
  ) {
    const pxPortrait = pxW < pxH;
    const physLandscape = physFirst > physSecond;
    if (pxPortrait === physLandscape) {
      warnings.push({
        code: 'rule-dimension-order-ambiguous',
        severity: 'warn',
        params: { first: physFirst, second: physSecond, unit: physUnit ?? 'cm' },
      });
    }
  }

  // 5. Standalone unitless W×H fallback (e.g. "200×230" when not yet matched)
  if (rule.widthPx === undefined && rule.heightPx === undefined) {
    const bareDimRegex = /\b(\d{2,5})\s*[×xX*]\s*(\d{2,5})\b/;
    const bareMatch = bareDimRegex.exec(remaining);
    if (bareMatch) {
      rule.widthPx = Math.round(Number(bareMatch[1]));
      rule.heightPx = Math.round(Number(bareMatch[2]));
      consume(bareMatch[0]);
    }
  }

  // 6. Byte size range (e.g. "20–50 KB", "between 10 and 20 KB", "10 to 20 kb")
  const rangeRegex =
    /(?:between\s+)?(\d+(?:\.\d+)?)\s*(kb|mb|kbytes?|mbytes?)?\s*(?:[-–—]|to|and)\s*(\d+(?:\.\d+)?)\s*(kb|mb|kbytes?|mbytes?)\b/i;
  const rangeMatch = rangeRegex.exec(remaining);
  if (rangeMatch) {
    const minVal = Number(rangeMatch[1]);
    const maxUnitRaw = rangeMatch[4] ?? 'kb';
    const minUnitRaw = rangeMatch[2] ?? maxUnitRaw;
    const maxVal = Number(rangeMatch[3]);

    if (Number.isFinite(minVal) && Number.isFinite(maxVal)) {
      rule.minKb = unitToKb(minVal, minUnitRaw);
      rule.maxKb = unitToKb(maxVal, maxUnitRaw);
      rule.minBytes = minUnitToBytes(minVal, minUnitRaw);
      rule.maxBytes = maxUnitToBytes(maxVal, maxUnitRaw);
      consume(rangeMatch[0]);
    }
  } else {
    // 7. Single max size (e.g. "under 100kb", "max 2 MB", "<= 500 KB")
    const maxRegex =
      /(?:under|max(?:imum)?|up\s+to|less\s+than|below|not\s+more\s+than|at\s+most|<=?)\s*(\d+(?:\.\d+)?)\s*(kb|mb|kbytes?|mbytes?)\b/i;
    const maxMatch = maxRegex.exec(remaining);
    if (maxMatch) {
      const val = Number(maxMatch[1]);
      const unit = maxMatch[2] ?? 'kb';
      if (Number.isFinite(val)) {
        rule.maxKb = unitToKb(val, unit);
        rule.maxBytes = maxUnitToBytes(val, unit);
        consume(maxMatch[0]);
      }
    }

    // 8. Single min size (e.g. "at least 10 KB", "min 20 KB", ">= 20 KB")
    const minRegex =
      /(?:at\s+least|min(?:imum)?|more\s+than|>=?)\s*(\d+(?:\.\d+)?)\s*(kb|mb|kbytes?|mbytes?)\b/i;
    const minMatch = minRegex.exec(remaining);
    if (minMatch) {
      const val = Number(minMatch[1]);
      const unit = minMatch[2] ?? 'kb';
      if (Number.isFinite(val)) {
        rule.minKb = unitToKb(val, unit);
        rule.minBytes = minUnitToBytes(val, unit);
        consume(minMatch[0]);
      }
    }
  }

  // Flag KB ambiguity or inverted window conflicts
  if (
    rule.minBytes !== undefined &&
    rule.maxBytes !== undefined &&
    rule.minBytes > rule.maxBytes
  ) {
    kbWindowConflict = true;
    warnings.push({
      code: 'rule-kb-window-conflict',
      severity: 'warn',
      params: { minBytes: rule.minBytes, maxBytes: rule.maxBytes },
    });
  }

  // 9. Background
  const bgRegex = /\b(?:white|light)\s+(?:background|bg|paper)\b/i;
  const bgMatch = bgRegex.exec(remaining);
  if (bgMatch) {
    rule.background = '#FFFFFF';
    consume(bgMatch[0]);
  }

  // 10. Grayscale / black and white
  const grayRegex = /\b(?:gray\s*scale|grey\s*scale|black\s*(?:and|&)\s*white|b\s*&\s*w)\b/i;
  const grayMatch = grayRegex.exec(remaining);
  if (grayMatch) {
    rule.grayscale = true;
    consume(grayMatch[0]);
  }

  // Collect leftover non-trivial hints after stripping connectors (like "at", "with", "in", "size")
  const unparsedHints = remaining
    .split(/[,;\n|]+/)
    .map((part) =>
      part
        .replace(/^\s*(?:at|with|in|of|on|and|or|size|format|dimensions?|resolution|only)\b\s*/gi, '')
        .replace(/\s*\b(?:at|with|in|of|on|and|or|only)\s*$/gi, '')
        .trim(),
    )
    .filter((part) => part.length > 0 && /[a-z0-9]/i.test(part));

  return {
    rule,
    matchedClauses,
    warnings,
    kbWindowConflict,
    unparsedHints,
  };
}
