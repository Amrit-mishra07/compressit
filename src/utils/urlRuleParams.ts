import { kbToMaxBytes, kbToMinBytes } from '../core/bytes.ts';
import { PRESETS } from '../data/presets.ts';
import type { FormRule, PresetRule, SupportedFormat } from '../types/index.ts';

const MAX_IMAGE_RULE_BYTES = 50_000_000;
const MIN_IMAGE_RULE_BYTES = 1_024;
const MAX_PDF_RULE_BYTES = 150_000_000;
const MIN_PDF_RULE_BYTES = 10_000;
const MAX_SIDE_PX = 16_384;
const MIN_DPI = 36;
const MAX_DPI = 1_200;

export interface ParsedImageQueryRule {
  preset?: PresetRule;
  rule: FormRule;
  label: string;
}

export interface ParsedPdfQueryTarget {
  maxBytes: number;
  kbValue: number;
  unit: 'kb' | 'mb';
}

function parseByteSizeParam(raw: string | null, minAllowed: number, maxAllowed: number): number | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase();
  const match = /^(\d+(?:\.\d+)?)\s*(b|kb|mb)?$/.exec(cleaned);
  if (!match) return null;
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num <= 0) return null;
  const unit = match[2] ?? 'kb';
  let bytes = 0;
  if (unit === 'b') bytes = Math.floor(num);
  else if (unit === 'mb') bytes = kbToMaxBytes(num * 1000);
  else bytes = kbToMaxBytes(num);
  if (bytes < minAllowed || bytes > maxAllowed) return null;
  return bytes;
}

function parseMinByteSizeParam(raw: string | null, maxAllowed: number): number | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase();
  const match = /^(\d+(?:\.\d+)?)\s*(b|kb|mb)?$/.exec(cleaned);
  if (!match) return null;
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num < 0) return null;
  if (num === 0) return 0;
  const unit = match[2] ?? 'kb';
  let bytes = 0;
  if (unit === 'b') bytes = Math.ceil(num);
  else if (unit === 'mb') bytes = kbToMinBytes(num * 1000);
  else bytes = kbToMinBytes(num);
  if (bytes > maxAllowed) return null;
  return bytes;
}

function parseBoundedInt(raw: string | null, min: number, max: number): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const val = Number(trimmed);
  if (!Number.isSafeInteger(val) || val < min || val > max) return undefined;
  return val;
}

function parseFormatParam(raw: string | null): SupportedFormat[] {
  if (!raw) return [];
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'jpg' || normalized === 'jpeg') return ['jpeg'];
  if (normalized === 'png') return ['png'];
  if (normalized === 'webp') return ['webp'];
  return [];
}

function formatRuleLabel(rule: FormRule): string {
  const parts: string[] = [];
  if (rule.widthPx && rule.heightPx) {
    parts.push(`${rule.widthPx}×${rule.heightPx} px`);
  }
  const maxKb = Math.round(rule.maxBytes / 1000);
  if (rule.minBytes && rule.minBytes > 0) {
    const minKb = Math.round(rule.minBytes / 1024);
    parts.push(`${minKb}–${maxKb} KB`);
  } else {
    parts.push(`≤ ${maxKb} KB`);
  }
  if (rule.formats.length === 1) {
    parts.push(rule.formats[0] === 'jpeg' ? 'JPG' : rule.formats[0]!.toUpperCase());
  }
  return parts.join(' · ');
}

/**
 * Parses safe, bounded URL query parameters for `/image` deep links & AI agents:
 *   ?preset=ibps-po-photo
 *   ?max=50kb&min=20kb&w=200&h=230&dpi=200&format=jpg&gray=1
 */
export function parseImageQueryRule(search: string): ParsedImageQueryRule | null {
  if (!search || search === '?') return null;
  const params = new URLSearchParams(search);
  if (params.get('shared') === '1') return null;

  const presetId = params.get('preset')?.trim();
  if (presetId) {
    const matched = PRESETS.find((p) => p.id === presetId);
    if (matched) {
      return {
        preset: matched,
        rule: {
          minBytes: matched.minBytes,
          maxBytes: matched.maxBytes,
          widthPx: matched.widthPx,
          heightPx: matched.heightPx,
          formats: matched.formats,
          dpi: matched.dpi,
          grayscale: matched.grayscale,
          background: matched.background,
          filenamePattern: matched.filenamePattern,
          sourceUrl: matched.sourceUrl,
          verifiedOn: matched.verifiedOn,
        },
        label: formatRuleLabel({
          minBytes: matched.minBytes,
          maxBytes: matched.maxBytes,
          widthPx: matched.widthPx,
          heightPx: matched.heightPx,
          formats: matched.formats,
        }),
      };
    }
  }

  const maxBytes = parseByteSizeParam(
    params.get('max'),
    MIN_IMAGE_RULE_BYTES,
    MAX_IMAGE_RULE_BYTES,
  );
  if (maxBytes === null) return null;

  const minBytes = parseMinByteSizeParam(params.get('min'), MAX_IMAGE_RULE_BYTES);
  const widthPx = parseBoundedInt(params.get('w'), 1, MAX_SIDE_PX);
  const heightPx = parseBoundedInt(params.get('h'), 1, MAX_SIDE_PX);
  const dpi = parseBoundedInt(params.get('dpi'), MIN_DPI, MAX_DPI);
  const formats = parseFormatParam(params.get('format'));
  const grayRaw = params.get('gray')?.trim().toLowerCase();
  const grayscale = grayRaw === '1' || grayRaw === 'true';

  const rule: FormRule = {
    maxBytes,
    formats,
    ...(minBytes !== null && minBytes > 0 ? { minBytes } : {}),
    ...(widthPx !== undefined ? { widthPx } : {}),
    ...(heightPx !== undefined ? { heightPx } : {}),
    ...(dpi !== undefined ? { dpi } : {}),
    ...(grayscale ? { grayscale: true } : {}),
  };

  return {
    rule,
    label: formatRuleLabel(rule),
  };
}

/**
 * Parses safe, bounded URL query parameters for `/pdf` deep links & AI agents:
 *   ?max=500kb  |  ?max=1mb  |  ?max=200
 */
export function parsePdfQueryTarget(search: string): ParsedPdfQueryTarget | null {
  if (!search || search === '?') return null;
  const params = new URLSearchParams(search);
  if (params.get('shared') === '1') return null;

  const raw = params.get('max')?.trim().toLowerCase();
  if (!raw) return null;
  const match = /^(\d+(?:\.\d+)?)\s*(b|kb|mb)?$/.exec(raw);
  if (!match) return null;
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num <= 0) return null;
  const rawUnit = match[2] ?? 'kb';

  let maxBytes = 0;
  let kbValue = 0;
  let unit: 'kb' | 'mb' = 'kb';
  if (rawUnit === 'mb') {
    maxBytes = kbToMaxBytes(num * 1000);
    kbValue = Math.round(num * 1000);
    unit = 'mb';
  } else if (rawUnit === 'b') {
    maxBytes = Math.floor(num);
    kbValue = Math.max(1, Math.round(maxBytes / 1000));
    unit = 'kb';
  } else {
    maxBytes = kbToMaxBytes(num);
    kbValue = num;
    unit = 'kb';
  }

  if (maxBytes < MIN_PDF_RULE_BYTES || maxBytes > MAX_PDF_RULE_BYTES) return null;
  return { maxBytes, kbValue, unit };
}
