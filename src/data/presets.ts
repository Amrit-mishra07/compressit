import { kbToMaxBytes, kbToMinBytes } from '../core/bytes.ts';
import type { PresetRule } from '../types/index.ts';

export const IBPS_SOURCE_URL =
  'https://ibpsreg.ibps.in/crppoxvijun26/uploads/loadpdf.php?file=k7m5p+fQ15erzNvj0OHb09Pb2JeEcNvImGKn6KK2rL1x&t=1LHArOLA2di0yczXwNDa083LmNWypw==';
export const IBPS_VERIFIED_ON = '2026-12-22';
export const IBPS_PDF_METADATA_DATE = '2026-06-30';

export const PRESET_GROUPS = [
  { id: 'ibps-crp-po-mt-xvi', labelKey: 'presetGroup.ibps' },
  { id: 'generic', labelKey: 'presetGroup.generic' },
] as const;

export const PRESETS: readonly PresetRule[] = [
  // Verified IBPS CRP PO/MT-XVI (2026) — photo_upload_guide.pdf (metadata date: 30 June 2026)
  {
    id: 'ibps-po-photo',
    group: 'ibps-crp-po-mt-xvi',
    labelKey: 'ibps.photo',
    docKind: 'photo',
    allowBinarize: false,
    minKbOriginal: 20,
    maxKbOriginal: 50,
    minBytes: kbToMinBytes(20),
    maxBytes: kbToMaxBytes(50),
    widthPx: 200,
    heightPx: 230,
    formats: ['jpeg'],
    dpi: 200,
    background: '#FFFFFF',
    sourceUrl: IBPS_SOURCE_URL,
    verifiedOn: IBPS_VERIFIED_ON,
  },
  {
    id: 'ibps-po-signature',
    group: 'ibps-crp-po-mt-xvi',
    labelKey: 'ibps.signature',
    docKind: 'signature',
    allowBinarize: true,
    minKbOriginal: 10,
    maxKbOriginal: 20,
    minBytes: kbToMinBytes(10),
    maxBytes: kbToMaxBytes(20),
    widthPx: 140,
    heightPx: 60,
    formats: ['jpeg'],
    dpi: 200,
    background: '#FFFFFF',
    sourceUrl: IBPS_SOURCE_URL,
    verifiedOn: IBPS_VERIFIED_ON,
  },
  {
    id: 'ibps-po-thumb',
    group: 'ibps-crp-po-mt-xvi',
    labelKey: 'ibps.thumb',
    docKind: 'thumb',
    allowBinarize: false, // HARD guard: never binarise thumb impressions
    minKbOriginal: 20,
    maxKbOriginal: 50,
    minBytes: kbToMinBytes(20),
    maxBytes: kbToMaxBytes(50),
    widthPx: 240,
    heightPx: 240,
    formats: ['jpeg'],
    dpi: 200,
    background: '#FFFFFF',
    sourceUrl: IBPS_SOURCE_URL,
    verifiedOn: IBPS_VERIFIED_ON,
  },
  {
    id: 'ibps-po-declaration',
    group: 'ibps-crp-po-mt-xvi',
    labelKey: 'ibps.declaration',
    docKind: 'declaration',
    allowBinarize: true,
    minKbOriginal: 50,
    maxKbOriginal: 100,
    minBytes: kbToMinBytes(50),
    maxBytes: kbToMaxBytes(100),
    widthPx: 800,
    heightPx: 400,
    formats: ['jpeg'],
    dpi: 200,
    background: '#FFFFFF',
    sourceUrl: IBPS_SOURCE_URL,
    verifiedOn: IBPS_VERIFIED_ON,
  },
  // Generic presets (no fake sourceUrl or verification date)
  {
    id: 'generic-form-photo',
    group: 'generic',
    labelKey: 'generic.photo',
    docKind: 'photo',
    allowBinarize: false,
    maxKbOriginal: 100,
    maxBytes: kbToMaxBytes(100),
    formats: ['jpeg'],
  },
  {
    id: 'generic-signature',
    group: 'generic',
    labelKey: 'generic.signature',
    docKind: 'signature',
    allowBinarize: true,
    maxKbOriginal: 20,
    maxBytes: kbToMaxBytes(20),
    formats: ['jpeg'],
  },
  {
    id: 'generic-email',
    group: 'generic',
    labelKey: 'generic.email',
    docKind: 'other',
    allowBinarize: false,
    maxKbOriginal: 1000,
    maxBytes: kbToMaxBytes(1000),
    formats: ['jpeg', 'png', 'webp'],
  },
];

export function getPresetById(id: string): PresetRule | undefined {
  return PRESETS.find((preset) => preset.id === id);
}
