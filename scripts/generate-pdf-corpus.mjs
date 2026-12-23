#!/usr/bin/env node
/**
 * Deterministic Stage 2 PDF test corpus generator & verifier.
 *
 * Outputs (100% synthetic/procedural, zero PII):
 *   - tests/fixtures/pdf/generated/*.pdf  (gitignored)
 *   - tests/corpus/pdf-manifest.json      (committed metadata)
 *
 * Dependencies (local machine):
 *   - @cantoo/pdf-lib@2.11.1, pdfjs-dist@6.5.438
 *   - rsvg-convert (Devanagari + vector SVGs with Noto Sans Devanagari)
 *   - ~/miniconda3/envs/ml_lab/bin/python (Pillow + numpy for synthetic scans/photos)
 *   - /usr/bin/python3 (cryptography for deterministic RSA-2048 CMS detached signature)
 *   - openssl (verification of detached CMS signature against ByteRange)
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFString,
  StandardFonts,
  rgb,
} from '@cantoo/pdf-lib';
import { getDocument, PasswordResponses, PermissionFlag } from 'pdfjs-dist/legacy/build/pdf.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(REPO_ROOT, 'tests', 'fixtures', 'pdf', 'generated');
const MANIFEST_PATH = path.join(REPO_ROOT, 'tests', 'corpus', 'pdf-manifest.json');
const PY_HELPER = path.join(__dirname, 'generate-pdf-corpus-py.py');

const ML_PYTHON = path.join(os.homedir(), 'miniconda3', 'envs', 'ml_lab', 'bin', 'python');
const SYS_PYTHON = '/usr/bin/python3';
const FIXED_DATE = new Date('2026-01-01T00:00:00.000Z');
const A4_W = 595.28;
const A4_H = 841.89;
const SEED = 20261222;
const OPEN_PASSWORD = 'test-open-123';
const OWNER_PASSWORD = 'test-owner-456';
const SIG_HEX_LEN = 16384; // 8192 raw bytes placeholder for CMS DER signature
const NON_ASCII_NAME = 'non-ascii-नाम-दस्तावेज़.pdf';

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function setFixedMetadata(doc, title) {
  doc.setTitle(title);
  doc.setAuthor('CompressIt Synthetic Corpus');
  doc.setSubject('Stage 2 PDF Test Fixture (Zero PII)');
  doc.setCreator('scripts/generate-pdf-corpus.mjs');
  doc.setProducer('CompressIt Synthetic Generator');
  doc.setCreationDate(FIXED_DATE);
  doc.setModificationDate(FIXED_DATE);
}

function writeFixture(filename, bytes) {
  const fullPath = path.join(OUT_DIR, filename);
  fs.writeFileSync(fullPath, bytes);
  return fullPath;
}

function runCmd(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...opts,
  });
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function renderSvgToPdf(svgString, tmpDir, stem) {
  const svgPath = path.join(tmpDir, `${stem}.svg`);
  const pdfPath = path.join(tmpDir, `${stem}.pdf`);
  fs.writeFileSync(svgPath, svgString, 'utf8');
  runCmd('rsvg-convert', ['-f', 'pdf', '-o', pdfPath, svgPath]);
  return new Uint8Array(fs.readFileSync(pdfPath));
}

// --- 1. photo-heavy.pdf ---
async function buildPhotoHeavy(assetsDir) {
  const doc = await PDFDocument.create();
  setFixedMetadata(doc, 'Synthetic Photo-Heavy Document');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  // Embed logo ONCE and reuse across all 4 pages (shared XObject ref).
  const logoBytes = fs.readFileSync(path.join(assetsDir, 'logo.png'));
  const logoImg = await doc.embedPng(logoBytes);

  for (let i = 0; i < 4; i++) {
    const page = doc.addPage([A4_W, A4_H]);
    const photoBytes = fs.readFileSync(path.join(assetsDir, `photo-${i + 1}.jpg`));
    const photoImg = await doc.embedJpg(photoBytes);

    page.drawRectangle({ x: 0, y: 0, width: A4_W, height: A4_H, color: rgb(0.98, 0.98, 0.97) });
    page.drawImage(logoImg, { x: 42, y: A4_H - 94, width: 52, height: 52 });
    page.drawText(`Synthetic Photo Report - Page ${i + 1} of 4`, {
      x: 108,
      y: A4_H - 62,
      size: 20,
      font: bold,
      color: rgb(0.11, 0.17, 0.24),
    });
    page.drawText('Shared logo XObject reused across every page; procedural JPEG photo below.', {
      x: 108,
      y: A4_H - 84,
      size: 10,
      font,
      color: rgb(0.32, 0.36, 0.42),
    });

    const imgW = A4_W - 84;
    const imgH = imgW * (photoImg.height / photoImg.width);
    page.drawImage(photoImg, { x: 42, y: A4_H - 132 - imgH, width: imgW, height: imgH });

    page.drawRectangle({ x: 42, y: 64, width: imgW, height: 220, color: rgb(0.94, 0.95, 0.96) });
    page.drawText(`Figure ${i + 1}: Procedural landscape fixture (${photoImg.width}x${photoImg.height} JPEG)`, {
      x: 56,
      y: 256,
      size: 12,
      font: bold,
      color: rgb(0.14, 0.18, 0.24),
    });
    page.drawText('Generated deterministically with numpy + Pillow (seed 20261222).', {
      x: 56,
      y: 234,
      size: 10,
      font,
      color: rgb(0.28, 0.32, 0.38),
    });
    page.drawImage(logoImg, { x: A4_W - 102, y: 78, width: 42, height: 42 });
    page.drawText(`CompressIt Stage 2 Corpus | Page ${i + 1}`, {
      x: 56,
      y: 88,
      size: 9,
      font,
      color: rgb(0.4, 0.42, 0.46),
    });
  }

  return await doc.save({ useObjectStreams: true });
}

// --- 2. smask-image.pdf ---
async function buildSmaskImage(assetsDir) {
  const doc = await PDFDocument.create();
  setFixedMetadata(doc, 'Synthetic SMask Alpha Image');
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const font = await doc.embedFont(StandardFonts.Helvetica);

  const page = doc.addPage([A4_W, A4_H]);
  // Vivid multi-band colored background so the soft mask transparency is unmistakable.
  page.drawRectangle({ x: 0, y: 0, width: A4_W, height: A4_H, color: rgb(0.08, 0.36, 0.44) });
  for (let i = 0; i < 8; i++) {
    page.drawRectangle({
      x: i * 76,
      y: 0,
      width: 38,
      height: A4_H,
      color: i % 2 === 0 ? rgb(0.92, 0.56, 0.16) : rgb(0.14, 0.48, 0.54),
      opacity: 0.72,
    });
  }
  page.drawRectangle({ x: 36, y: A4_H - 110, width: A4_W - 72, height: 74, color: rgb(0.06, 0.14, 0.2) });
  page.drawText('Paired RGB + 8-bit Grayscale /SMask Test', {
    x: 56,
    y: A4_H - 66,
    size: 20,
    font: bold,
    color: rgb(1, 1, 1),
  });
  page.drawText('Drawn over a striped teal/amber vector background to validate paired SMask handling.', {
    x: 56,
    y: A4_H - 92,
    size: 10,
    font,
    color: rgb(0.86, 0.92, 0.94),
  });

  const rgbaBytes = fs.readFileSync(path.join(assetsDir, 'smask-rgba.png'));
  const smaskImg = await doc.embedPng(rgbaBytes);
  page.drawImage(smaskImg, { x: 88, y: 200, width: 420, height: 420 });

  return await doc.save({ useObjectStreams: false });
}

// --- 3. long-scan.pdf ---
async function buildLongScan(assetsDir) {
  const doc = await PDFDocument.create();
  setFixedMetadata(doc, 'Synthetic 12-Page Shadowed Scan');
  for (let i = 0; i < 12; i++) {
    const page = doc.addPage([A4_W, A4_H]);
    const jpgBytes = fs.readFileSync(path.join(assetsDir, `scan-${String(i + 1).padStart(2, '0')}.jpg`));
    const img = await doc.embedJpg(jpgBytes);
    page.drawImage(img, { x: 0, y: 0, width: A4_W, height: A4_H });
  }
  return await doc.save({ useObjectStreams: true });
}

// --- 4. ocr-scan.pdf ---
async function buildOcrScan(assetsDir) {
  const doc = await PDFDocument.create();
  setFixedMetadata(doc, 'Synthetic Scanned PDF with Invisible OCR Layer');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const metaList = JSON.parse(fs.readFileSync(path.join(assetsDir, 'ocr-meta.json'), 'utf8'));

  for (let i = 0; i < 2; i++) {
    const page = doc.addPage([A4_W, A4_H]);
    const jpgBytes = fs.readFileSync(path.join(assetsDir, `ocr-${String(i + 1).padStart(2, '0')}.jpg`));
    const img = await doc.embedJpg(jpgBytes);
    page.drawImage(img, { x: 0, y: 0, width: A4_W, height: A4_H });

    const meta = metaList[i];
    const scaleX = A4_W / meta.width;
    const scaleY = A4_H / meta.height;

    const fontKey = 'FOCR';
    const resDict = page.node.Resources();
    let fontsDict = resDict.lookupMaybe(PDFName.of('Font'), PDFDict);
    if (!fontsDict) {
      fontsDict = doc.context.obj({});
      resDict.set(PDFName.of('Font'), fontsDict);
    }
    fontsDict.set(PDFName.of(fontKey), font.ref);

    // Emit literal `3 Tr` (invisible text rendering mode) OCR layer over the raster image.
    const ops = ['q', 'BT', '3 Tr'];
    for (const line of meta.lines) {
      const fontSizePt = Math.max(8, Number((line.fontSizePx * scaleY).toFixed(2)));
      const xPt = Number((line.xPx * scaleX).toFixed(2));
      const yPt = Number((A4_H - (line.yTopPx * scaleY) - fontSizePt * 0.85).toFixed(2));
      const safe = line.text.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
      ops.push(`/${fontKey} ${fontSizePt} Tf`);
      ops.push(`1 0 0 1 ${xPt} ${yPt} Tm`);
      ops.push(`(${safe}) Tj`);
    }
    ops.push('0 Tr', 'ET', 'Q');
    const ocrStream = doc.context.flateStream(ops.join('\n') + '\n');
    const ocrRef = doc.context.register(ocrStream);
    const existingContents = page.node.Contents();
    if (existingContents instanceof PDFArray) {
      existingContents.push(ocrRef);
    } else if (existingContents) {
      page.node.set(PDFName.of('Contents'), doc.context.obj([existingContents, ocrRef]));
    } else {
      page.node.set(PDFName.of('Contents'), ocrRef);
    }
  }

  return await doc.save({ useObjectStreams: false });
}

// --- 5. digital-vector.pdf ---
async function buildDigitalVector(tmpDir) {
  const barHeights = [142, 196, 128, 224, 178, 240, 205, 166, 212, 188];
  const barsSvg = barHeights
    .map((h, i) => {
      const x = 68 + i * 44;
      const y = 510 - h;
      const col = i % 2 === 0 ? '#1b6ca8' : '#2a9d8f';
      return `<rect x="${x}" y="${y}" width="28" height="${h}" rx="3" fill="${col}"/>` +
        `<text x="${x + 14}" y="528" font-size="9" text-anchor="middle" fill="#334155">M${i + 1}</text>`;
    })
    .join('\n');

  const tableRows = Array.from({ length: 10 }, (_, i) => {
    const y = 598 + i * 20;
    const bg = i % 2 === 0 ? '#f8fafc' : '#ffffff';
    return `<rect x="44" y="${y}" width="507" height="20" fill="${bg}" stroke="#cbd5e1" stroke-width="0.6"/>` +
      `<text x="54" y="${y + 13}" font-size="9" fill="#0f172a">VEC-${100 + i}</text>` +
      `<text x="148" y="${y + 13}" font-size="9" fill="#334155">Synthetic Vector Channel ${i + 1}</text>` +
      `<text x="390" y="${y + 13}" font-size="9" text-anchor="end" fill="#0f172a">${(12.5 + i * 3.25).toFixed(2)} pt</text>` +
      `<text x="470" y="${y + 13}" font-size="9" text-anchor="end" fill="#0f172a">${94 + (i % 5)}%</text>` +
      `<text x="540" y="${y + 13}" font-size="9" text-anchor="end" fill="#15803d">PASS</text>`;
  }).join('\n');

  const svg1 = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="595.28" height="841.89" viewBox="0 0 595.28 841.89">
  <rect width="595.28" height="841.89" fill="#ffffff"/>
  <rect x="36" y="34" width="523.28" height="68" rx="8" fill="#0f2942"/>
  <text x="58" y="64" font-family="DejaVu Sans" font-size="20" font-weight="bold" fill="#ffffff">Digital Vector Specification Report</text>
  <text x="58" y="85" font-family="DejaVu Sans" font-size="10" fill="#cbd5e1">Pure vector geometry, Bezier curves, tables, and embedded font — zero raster images</text>

  <g stroke="#e2e8f0" stroke-width="0.7">
    ${Array.from({ length: 7 }, (_, i) => `<line x1="56" y1="${150 + i * 24}" x2="538" y2="${150 + i * 24}"/>`).join('')}
    ${Array.from({ length: 13 }, (_, i) => `<line x1="${56 + i * 40}" y1="150" x2="${56 + i * 40}" y2="294"/>`).join('')}
  </g>
  <path d="M56 266 C110 210, 150 280, 210 202 S310 156, 370 214 S470 164, 538 184" fill="none" stroke="#1b6ca8" stroke-width="2.5"/>
  <path d="M56 284 C120 248, 175 238, 240 250 S350 202, 420 228 S495 190, 538 208" fill="none" stroke="#e07a5f" stroke-width="2.2" stroke-dasharray="6,3"/>
  <path d="M56 266 C110 210, 150 280, 210 202 S310 156, 370 214 S470 164, 538 184 L538 294 L56 294 Z" fill="#1b6ca8" fill-opacity="0.12"/>
  <text x="56" y="138" font-family="DejaVu Sans" font-size="12" font-weight="bold" fill="#0f172a">Figure 1: Cubic Bezier Throughput Envelope</text>

  <rect x="44" y="324" width="507" height="222" rx="6" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1"/>
  <text x="60" y="346" font-family="DejaVu Sans" font-size="12" font-weight="bold" fill="#0f172a">Figure 2: Monthly Synthetic Vector Telemetry</text>
  <line x1="58" y1="510" x2="534" y2="510" stroke="#64748b" stroke-width="1"/>
  ${barsSvg}

  <text x="44" y="570" font-family="DejaVu Sans" font-size="12" font-weight="bold" fill="#0f172a">Table 1: Geometry Precision Metrics</text>
  <rect x="44" y="578" width="507" height="20" fill="#1e3a5f"/>
  <text x="54" y="592" font-family="DejaVu Sans" font-size="9" font-weight="bold" fill="#ffffff">CODE</text>
  <text x="148" y="592" font-family="DejaVu Sans" font-size="9" font-weight="bold" fill="#ffffff">CHANNEL</text>
  <text x="390" y="592" font-family="DejaVu Sans" font-size="9" font-weight="bold" text-anchor="end" fill="#ffffff">WIDTH</text>
  <text x="470" y="592" font-family="DejaVu Sans" font-size="9" font-weight="bold" text-anchor="end" fill="#ffffff">SCORE</text>
  <text x="540" y="592" font-family="DejaVu Sans" font-size="9" font-weight="bold" text-anchor="end" fill="#ffffff">STATUS</text>
  ${tableRows}

  <text x="44" y="818" font-family="DejaVu Sans" font-size="8.5" fill="#64748b">CompressIt Stage 2 Synthetic Corpus — Digital Vector Page 1 of 2</text>
</svg>`;

  const ringSegments = [
    { cx: 185, cy: 270, r: 92, color: '#1b6ca8', dash: '185 393', offset: '0' },
    { cx: 185, cy: 270, r: 92, color: '#2a9d8f', dash: '140 438', offset: '-185' },
    { cx: 185, cy: 270, r: 92, color: '#e9c46a', dash: '128 450', offset: '-325' },
    { cx: 185, cy: 270, r: 92, color: '#e07a5f', dash: '125 453', offset: '-453' },
  ]
    .map(
      (s) =>
        `<circle cx="${s.cx}" cy="${s.cy}" r="${s.r}" fill="none" stroke="${s.color}" stroke-width="26" stroke-dasharray="${s.dash}" stroke-dashoffset="${s.offset}"/>`,
    )
    .join('\n');

  const flowNodes = [
    { x: 52, y: 455, label: 'Parse PDF', sub: 'pdf-lib / xref' },
    { x: 182, y: 455, label: 'Analyze', sub: 'CTM &amp; Breakdown' },
    { x: 312, y: 455, label: 'Optimize', sub: 'Engines 1 - 4' },
    { x: 442, y: 455, label: 'Verify', sub: 'SSIM2 &amp; Text' },
  ]
    .map(
      (n, idx) =>
        `<rect x="${n.x}" y="${n.y}" width="102" height="58" rx="8" fill="#f1f5f9" stroke="#1b6ca8" stroke-width="1.6"/>` +
        `<text x="${n.x + 51}" y="${n.y + 25}" font-family="DejaVu Sans" font-size="11" font-weight="bold" text-anchor="middle" fill="#0f172a">${n.label}</text>` +
        `<text x="${n.x + 51}" y="${n.y + 42}" font-family="DejaVu Sans" font-size="8.5" text-anchor="middle" fill="#475569">${n.sub}</text>` +
        (idx < 3
          ? `<line x1="${n.x + 102}" y1="${n.y + 29}" x2="${n.x + 126}" y2="${n.y + 29}" stroke="#0f2942" stroke-width="2"/>` +
            `<polygon points="${n.x + 130},${n.y + 29} ${n.x + 122},${n.y + 24} ${n.x + 122},${n.y + 34}" fill="#0f2942"/>`
          : ''),
    )
    .join('\n');

  const spiralCurves = Array.from({ length: 18 }, (_, i) => {
    const r = 16 + i * 7;
    return `<ellipse cx="428" cy="270" rx="${r}" ry="${Math.round(r * 0.56)}" transform="rotate(${i * 10} 428 270)" fill="none" stroke="${i % 2 === 0 ? '#1b6ca8' : '#475569'}" stroke-width="0.9" opacity="0.65"/>`;
  }).join('\n');

  const svg2 = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="595.28" height="841.89" viewBox="0 0 595.28 841.89">
  <rect width="595.28" height="841.89" fill="#ffffff"/>
  <rect x="36" y="34" width="523.28" height="54" rx="8" fill="#1e3a5f"/>
  <text x="58" y="68" font-family="DejaVu Sans" font-size="18" font-weight="bold" fill="#ffffff">Vector Architecture &amp; Curves (Page 2)</text>

  <text x="52" y="128" font-family="DejaVu Sans" font-size="12" font-weight="bold" fill="#0f172a">Figure 3: Component Allocation Donut</text>
  ${ringSegments}
  <text x="185" y="266" font-family="DejaVu Sans" font-size="14" font-weight="bold" text-anchor="middle" fill="#0f172a">100%</text>
  <text x="185" y="284" font-family="DejaVu Sans" font-size="9" text-anchor="middle" fill="#64748b">Vector</text>

  <text x="332" y="128" font-family="DejaVu Sans" font-size="12" font-weight="bold" fill="#0f172a">Figure 4: Rotated Ellipse Lattice</text>
  ${spiralCurves}

  <text x="52" y="424" font-family="DejaVu Sans" font-size="12" font-weight="bold" fill="#0f172a">Figure 5: Client-Side Compression Pipeline</text>
  ${flowNodes}

  <rect x="52" y="556" width="492" height="196" rx="6" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1"/>
  <text x="72" y="586" font-family="DejaVu Sans" font-size="11" font-weight="bold" fill="#0f172a">Vector Verification Notes</text>
  <text x="72" y="612" font-family="DejaVu Sans" font-size="9.5" fill="#334155">1. Every primitive on pages 1 and 2 is a native PDF path or glyph outline.</text>
  <text x="72" y="634" font-family="DejaVu Sans" font-size="9.5" fill="#334155">2. Zero raster XObjects are embedded; rasterizing pages would destroy sharpness.</text>
  <text x="72" y="656" font-family="DejaVu Sans" font-size="9.5" fill="#334155">3. Ideal test case for Engine 3 (Ghostscript pdfwrite) vs Engines 1 and 2.</text>
  <text x="72" y="678" font-family="DejaVu Sans" font-size="9.5" fill="#334155">4. Fine hairlines (0.6 - 0.9 pt) reveal any aggressive rasterization artifacts.</text>
  <text x="72" y="700" font-family="DejaVu Sans" font-size="9.5" fill="#334155">5. Completely deterministic procedural SVG rendered via rsvg-convert -f pdf.</text>
  <text x="44" y="818" font-family="DejaVu Sans" font-size="8.5" fill="#64748b">CompressIt Stage 2 Synthetic Corpus — Digital Vector Page 2 of 2</text>
</svg>`;

  const pdf1 = renderSvgToPdf(svg1, tmpDir, 'vec1');
  const pdf2 = renderSvgToPdf(svg2, tmpDir, 'vec2');
  const merged = await PDFDocument.create();
  setFixedMetadata(merged, 'Synthetic Digital Vector Report');
  const d1 = await PDFDocument.load(pdf1);
  const d2 = await PDFDocument.load(pdf2);
  const [p1] = await merged.copyPages(d1, [0]);
  const [p2] = await merged.copyPages(d2, [0]);
  merged.addPage(p1);
  merged.addPage(p2);
  return await merged.save({ useObjectStreams: true });
}

// --- 6. hindi-text.pdf ---
async function buildHindiText(tmpDir) {
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="595.28" height="841.89" viewBox="0 0 595.28 841.89">
  <rect width="595.28" height="841.89" fill="#ffffff"/>
  <rect x="38" y="38" width="519.28" height="74" rx="6" fill="#183a5a"/>
  <text x="58" y="72" font-family="Noto Sans Devanagari" font-size="22" font-weight="bold" fill="#ffffff">सिंथेटिक हिंदी परीक्षण दस्तावेज़</text>
  <text x="58" y="96" font-family="Noto Sans Devanagari" font-size="11" fill="#dbeafe">कंप्रेसिट चरण 2 — देवनागरी आकारण एवं यूनिकोड निष्कर्षण सत्यापन (2026)</text>

  <text x="48" y="156" font-family="Noto Sans Devanagari" font-size="15" font-weight="bold" fill="#0f172a">1. सामान्य हिंदी अनुच्छेद</text>
  <text x="48" y="186" font-family="Noto Sans Devanagari" font-size="13" fill="#1e293b">भारत सरकार — नमूना परीक्षण सूचना (पूर्णतः सिंथेटिक, कोई व्यक्तिगत जानकारी नहीं)।</text>
  <text x="48" y="212" font-family="Noto Sans Devanagari" font-size="13" fill="#1e293b">यह दस्तावेज़ पीडीएफ संपीड़न के दौरान देवनागरी मात्राओं, संयुक्ताक्षरों और नुक़्ता वर्णों</text>
  <text x="48" y="238" font-family="Noto Sans Devanagari" font-size="13" fill="#1e293b">की अखंडता की जाँच करने के लिए बनाया गया है। प्रत्येक अक्षर स्पष्ट और पठनीय रहना चाहिए।</text>

  <text x="48" y="294" font-family="Noto Sans Devanagari" font-size="15" font-weight="bold" fill="#0f172a">2. नुक़्ता एवं विशेष वर्ण परीक्षण</text>
  <rect x="48" y="310" width="499" height="58" rx="4" fill="#f1f5f9" stroke="#94a3b8" stroke-width="1"/>
  <text x="66" y="346" font-family="Noto Sans Devanagari" font-size="16" fill="#0f172a">क़  ख़  ग़  ज़  ड़  ढ़  फ़   —   दस्तावेज़  फ़ॉन्ट  काग़ज़  ज़िला  सड़क  पढ़ाई</text>

  <text x="48" y="418" font-family="Noto Sans Devanagari" font-size="15" font-weight="bold" fill="#0f172a">3. संयुक्ताक्षर एवं हलंत (विराम) परीक्षण</text>
  <rect x="48" y="434" width="499" height="62" rx="4" fill="#f8fafc" stroke="#94a3b8" stroke-width="1"/>
  <text x="66" y="472" font-family="Noto Sans Devanagari" font-size="16" fill="#0f172a">क्र  क्ष  त्र  ज्ञ  प्र  श्री  द्व  द्ध  ष्ठ  स्त  त्त्व  ष्ट्र  द्य  क्त  ह्न</text>

  <text x="48" y="544" font-family="Noto Sans Devanagari" font-size="15" font-weight="bold" fill="#0f172a">4. स्वर मात्राएँ एवं अनुस्वार परीक्षण</text>
  <rect x="48" y="560" width="499" height="62" rx="4" fill="#f8fafc" stroke="#94a3b8" stroke-width="1"/>
  <text x="66" y="598" font-family="Noto Sans Devanagari" font-size="16" fill="#0f172a">क  का  कि  की  कु  कू  कृ  के  कै  को  कौ  कं  कँ  कः</text>

  <text x="48" y="670" font-family="Noto Sans Devanagari" font-size="15" font-weight="bold" fill="#0f172a">5. परीक्षण तालिका</text>
  <rect x="48" y="684" width="499" height="28" fill="#1e3a5f"/>
  <text x="64" y="703" font-family="Noto Sans Devanagari" font-size="11" font-weight="bold" fill="#ffffff">क्रम</text>
  <text x="128" y="703" font-family="Noto Sans Devanagari" font-size="11" font-weight="bold" fill="#ffffff">विवरण</text>
  <text x="430" y="703" font-family="Noto Sans Devanagari" font-size="11" font-weight="bold" fill="#ffffff">स्थिति</text>

  <rect x="48" y="712" width="499" height="28" fill="#ffffff" stroke="#cbd5e1" stroke-width="0.8"/>
  <text x="64" y="731" font-family="Noto Sans Devanagari" font-size="11" fill="#0f172a">1</text>
  <text x="128" y="731" font-family="Noto Sans Devanagari" font-size="11" fill="#0f172a">रिपोर्ट सत्यापन एवं कंप्रेसिट गुणवत्ता जाँच</text>
  <text x="430" y="731" font-family="Noto Sans Devanagari" font-size="11" fill="#15803d">सफल</text>

  <rect x="48" y="740" width="499" height="28" fill="#f8fafc" stroke="#cbd5e1" stroke-width="0.8"/>
  <text x="64" y="759" font-family="Noto Sans Devanagari" font-size="11" fill="#0f172a">2</text>
  <text x="128" y="759" font-family="Noto Sans Devanagari" font-size="11" fill="#0f172a">सिंथेटिक देवनागरी पाठ संरक्षण परीक्षण</text>
  <text x="430" y="759" font-family="Noto Sans Devanagari" font-size="11" fill="#15803d">सफल</text>
</svg>`;
  return renderSvgToPdf(svg, tmpDir, 'hindi');
}

// --- 7. signed-pdf.pdf ---
async function buildSignedPdf(tmpDir) {
  const doc = await PDFDocument.create();
  setFixedMetadata(doc, 'Synthetic Signed PDF');
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const font = await doc.embedFont(StandardFonts.Helvetica);

  const page = doc.addPage([A4_W, A4_H]);
  page.drawRectangle({ x: 36, y: 36, width: A4_W - 72, height: A4_H - 72, borderColor: rgb(0.14, 0.28, 0.44), borderWidth: 2 });
  page.drawText('SYNTHETIC DIGITALLY SIGNED DOCUMENT', { x: 64, y: A4_H - 96, size: 18, font: bold, color: rgb(0.1, 0.2, 0.32) });
  page.drawText('Signer CN: compressit-test-fixture (self-signed RSA-2048 test certificate)', { x: 64, y: A4_H - 130, size: 11, font, color: rgb(0.25, 0.3, 0.36) });
  page.drawText('Format: Adobe.PPKLite / adbe.pkcs7.detached CMS signature over exact ByteRange.', { x: 64, y: A4_H - 152, size: 11, font, color: rgb(0.25, 0.3, 0.36) });
  page.drawText('Warning: Compressing or rewriting this PDF invalidates the cryptographic signature.', { x: 64, y: A4_H - 190, size: 11, font: bold, color: rgb(0.62, 0.16, 0.16) });
  page.drawRectangle({ x: 64, y: 90, width: 260, height: 74, borderColor: rgb(0.14, 0.42, 0.24), borderWidth: 1.5, color: rgb(0.95, 0.99, 0.96) });
  page.drawText('Digitally Signed by', { x: 78, y: 142, size: 10, font, color: rgb(0.22, 0.3, 0.24) });
  page.drawText('compressit-test-fixture', { x: 78, y: 122, size: 12, font: bold, color: rgb(0.1, 0.35, 0.18) });
  page.drawText('Date: 2026-01-01 00:00:00 UTC', { x: 78, y: 104, size: 9, font, color: rgb(0.22, 0.3, 0.24) });

  const byteRangePlaceholder = PDFArray.withContext(doc.context);
  // 10-digit placeholders so replacing with exact offsets preserves total byte length.
  byteRangePlaceholder.push(PDFNumber.of(0));
  byteRangePlaceholder.push(PDFNumber.of(1000000000));
  byteRangePlaceholder.push(PDFNumber.of(1000000000));
  byteRangePlaceholder.push(PDFNumber.of(1000000000));

  const sigDict = doc.context.obj({
    Type: 'Sig',
    Filter: 'Adobe.PPKLite',
    SubFilter: 'adbe.pkcs7.detached',
    Name: PDFString.of('compressit-test-fixture'),
    Reason: PDFString.of('Synthetic test signature for CompressIt Stage 2'),
    Location: PDFString.of('Local Synthetic Test Corpus'),
    M: PDFString.of('D:20260101000000Z'),
    ByteRange: byteRangePlaceholder,
    Contents: PDFHexString.of('0'.repeat(SIG_HEX_LEN)),
  });
  const sigRef = doc.context.register(sigDict);

  const widgetDict = doc.context.obj({
    Type: 'Annot',
    Subtype: 'Widget',
    FT: 'Sig',
    T: PDFString.of('Signature1'),
    Rect: [64, 90, 324, 164],
    P: page.ref,
    F: 132,
    V: sigRef,
  });
  const widgetRef = doc.context.register(widgetDict);

  const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray) ?? doc.context.obj([]);
  annots.push(widgetRef);
  page.node.set(PDFName.of('Annots'), annots);

  const acroFormDict = doc.context.obj({
    Fields: [widgetRef],
    SigFlags: 3,
  });
  doc.catalog.set(PDFName.of('AcroForm'), doc.context.register(acroFormDict));

  const unsignedBytes = Buffer.from(await doc.save({ useObjectStreams: false }));
  const brNeedle = Buffer.from('/ByteRange [ 0 1000000000 1000000000 1000000000 ]', 'ascii');
  let brPos = unsignedBytes.indexOf(brNeedle);
  let activeNeedle = brNeedle;
  if (brPos === -1) {
    const altNeedle = Buffer.from('/ByteRange [0 1000000000 1000000000 1000000000]', 'ascii');
    brPos = unsignedBytes.indexOf(altNeedle);
    activeNeedle = altNeedle;
  }
  if (brPos === -1) {
    throw new Error('Could not locate /ByteRange placeholder in signed-pdf.pdf');
  }

  const contentsKey = Buffer.from('/Contents <', 'ascii');
  const ckPos = unsignedBytes.indexOf(contentsKey);
  if (ckPos === -1) {
    throw new Error('Could not locate /Contents placeholder in signed-pdf.pdf');
  }
  const ltIdx = ckPos + '/Contents '.length;
  const gtIdx = unsignedBytes.indexOf(0x3e, ltIdx); // '>'
  if (gtIdx - ltIdx - 1 !== SIG_HEX_LEN) {
    throw new Error(`Unexpected /Contents hex length: ${gtIdx - ltIdx - 1} !== ${SIG_HEX_LEN}`);
  }

  const byteRange = [0, ltIdx, gtIdx + 1, unsignedBytes.length - (gtIdx + 1)];
  const brReplacementStr = `/ByteRange [ ${byteRange[0]} ${byteRange[1]} ${byteRange[2]} ${byteRange[3]} ]`;
  if (brReplacementStr.length > activeNeedle.length) {
    throw new Error(`ByteRange replacement overflow: ${brReplacementStr.length} > ${activeNeedle.length}`);
  }
  const paddedInner = `[ ${byteRange.join(' ')} ]`.padEnd(activeNeedle.length - '/ByteRange '.length, ' ');
  const brReplacement = Buffer.from('/ByteRange ' + paddedInner, 'ascii');
  brReplacement.copy(unsignedBytes, brPos);

  const signedRegion = Buffer.concat([
    unsignedBytes.subarray(byteRange[0], byteRange[0] + byteRange[1]),
    unsignedBytes.subarray(byteRange[2], byteRange[2] + byteRange[3]),
  ]);

  const contentBinPath = path.join(tmpDir, 'sig-content.bin');
  const derPath = path.join(tmpDir, 'sig.der');
  const certPemPath = path.join(tmpDir, 'sig-cert.pem');
  fs.writeFileSync(contentBinPath, signedRegion);
  runCmd(SYS_PYTHON, [PY_HELPER, 'sign', contentBinPath, derPath, certPemPath]);

  const derBytes = fs.readFileSync(derPath);
  const derHex = derBytes.toString('hex').toUpperCase();
  if (derHex.length > SIG_HEX_LEN) {
    throw new Error(`CMS DER hex (${derHex.length}) exceeds placeholder (${SIG_HEX_LEN})`);
  }
  const paddedHex = derHex.padEnd(SIG_HEX_LEN, '0');
  Buffer.from(paddedHex, 'ascii').copy(unsignedBytes, ltIdx + 1);

  // Verify signature cryptographically with openssl right away.
  runCmd('openssl', [
    'cms',
    '-verify',
    '-binary',
    '-inform',
    'DER',
    '-in',
    derPath,
    '-content',
    contentBinPath,
    '-CAfile',
    certPemPath,
    '-purpose',
    'any',
    '-out',
    path.join(tmpDir, 'sig-verified.out'),
  ]);

  return { bytes: new Uint8Array(unsignedBytes), byteRange, derBytes: derBytes.length };
}

// --- 8. locked-open.pdf ---
async function buildLockedOpen() {
  const doc = await PDFDocument.create();
  setFixedMetadata(doc, 'Synthetic Locked Open-Password PDF');
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([A4_W, A4_H]);
  page.drawText('AES-256 Open-Password Protected PDF', { x: 64, y: A4_H - 96, size: 20, font: bold });
  page.drawText(`Synthetic user password: ${OPEN_PASSWORD}`, { x: 64, y: A4_H - 134, size: 12, font });
  page.drawText('This fixture verifies NEED_PASSWORD and INCORRECT_PASSWORD handling.', { x: 64, y: A4_H - 160, size: 11, font });
  doc.encrypt({
    userPassword: OPEN_PASSWORD,
    ownerPassword: OWNER_PASSWORD,
    algorithm: 'AES-256',
  });
  return await doc.save({ useObjectStreams: false });
}

// --- 9. restrictions-only.pdf ---
async function buildRestrictionsOnly() {
  const doc = await PDFDocument.create();
  setFixedMetadata(doc, 'Synthetic Restrictions-Only PDF');
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([A4_W, A4_H]);
  page.drawText('Owner-Password Restrictions-Only PDF', { x: 64, y: A4_H - 96, size: 20, font: bold });
  page.drawText('Empty user password: opens without prompting; printing/copying/modifying restricted.', { x: 64, y: A4_H - 134, size: 11, font });
  doc.encrypt({
    userPassword: '',
    ownerPassword: OWNER_PASSWORD,
    algorithm: 'AES-256',
    permissions: {
      printing: false,
      modifying: false,
      copying: false,
      annotating: false,
      fillingForms: false,
      contentAccessibility: false,
      documentAssembly: false,
    },
  });
  return await doc.save({ useObjectStreams: false });
}

// --- 10. fillable-form.pdf ---
async function buildFillableForm() {
  const doc = await PDFDocument.create();
  setFixedMetadata(doc, 'Synthetic Fillable AcroForm PDF');
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([A4_W, A4_H]);

  page.drawText('Synthetic Fillable Form (AcroForm)', { x: 56, y: A4_H - 80, size: 20, font: bold });
  const form = doc.getForm();

  page.drawText('Full Name:', { x: 56, y: A4_H - 140, size: 12, font });
  const nameField = form.createTextField('full_name');
  nameField.setText('Synthetic Applicant');
  nameField.addToPage(page, { x: 160, y: A4_H - 148, width: 260, height: 26 });

  page.drawText('Agree to synthetic test terms:', { x: 56, y: A4_H - 196, size: 12, font });
  const agreeBox = form.createCheckBox('agree_terms');
  agreeBox.check();
  agreeBox.addToPage(page, { x: 240, y: A4_H - 202, width: 20, height: 20 });

  page.drawText('Department:', { x: 56, y: A4_H - 256, size: 12, font });
  const dropdown = form.createDropdown('department');
  dropdown.addOptions(['Engineering', 'Operations', 'Finance', 'Research']);
  dropdown.select('Engineering');
  dropdown.addToPage(page, { x: 160, y: A4_H - 264, width: 220, height: 26 });

  return await doc.save({ useObjectStreams: false });
}

// --- 11. xfa-form.pdf ---
async function buildXfaForm() {
  const doc = await PDFDocument.create();
  setFixedMetadata(doc, 'Synthetic XFA Form PDF');
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([A4_W, A4_H]);
  page.drawText('Synthetic XFA Form Warning Fixture', { x: 56, y: A4_H - 86, size: 18, font: bold });
  page.drawText('Contains a minimal /XFA stream inside /AcroForm to verify XFA detection.', { x: 56, y: A4_H - 118, size: 11, font });

  const xfaXml = `<?xml version="1.0" encoding="UTF-8"?>
<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
  <template xmlns="http://www.xfa.org/schema/xfa-template/3.0/">
    <subform name="form1" layout="tb">
      <pageSet>
        <pageArea name="Page1"><contentArea x="0.5in" y="0.5in" w="7.2in" h="10in"/></pageArea>
      </pageSet>
      <field name="synthetic_field"><ui><textEdit/></ui><value><text>DEMO</text></value></field>
    </subform>
  </template>
  <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
    <xfa:data><form1><synthetic_field>DEMO</synthetic_field></form1></xfa:data>
  </xfa:datasets>
</xdp:xdp>
`;
  const xfaStream = doc.context.flateStream(xfaXml);
  const xfaRef = doc.context.register(xfaStream);
  const acroForm = doc.context.obj({
    Fields: [],
    XFA: [PDFString.of('xdp:xdp'), xfaRef],
    NeedAppearances: true,
  });
  doc.catalog.set(PDFName.of('AcroForm'), doc.context.register(acroForm));

  return await doc.save({ useObjectStreams: false });
}

// --- 12. with-attachments.pdf ---
async function buildWithAttachments() {
  const doc = await PDFDocument.create();
  setFixedMetadata(doc, 'Synthetic PDF with Embedded Attachment');
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([A4_W, A4_H]);
  page.drawText('PDF with Embedded File Attachment', { x: 56, y: A4_H - 86, size: 18, font: bold });
  page.drawText('Attached file: synthetic-notes.csv (text/csv)', { x: 56, y: A4_H - 118, size: 12, font });

  const payload = Buffer.from(
    'id,label,value\n1,alpha,10\n2,beta,20\n3,gamma,30\n',
    'utf8',
  );
  await doc.attach(payload, 'synthetic-notes.csv', {
    mimeType: 'text/csv',
    description: 'Synthetic CSV attachment for CompressIt PDF verification',
    creationDate: FIXED_DATE,
    modificationDate: FIXED_DATE,
  });
  return await doc.save({ useObjectStreams: false });
}

// --- 13. damaged-xref.pdf ---
async function buildDamagedXref() {
  const doc = await PDFDocument.create();
  setFixedMetadata(doc, 'Synthetic Damaged XRef PDF');
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 2; i++) {
    const page = doc.addPage([A4_W, A4_H]);
    page.drawText(`Damaged XRef Recovery Test - Page ${i + 1} of 2`, { x: 56, y: A4_H - 96, size: 18, font: bold });
    page.drawText('The xref table offsets in this file are intentionally corrupted.', { x: 56, y: A4_H - 130, size: 12, font });
  }
  const raw = Buffer.from(await doc.save({ useObjectStreams: false }));
  const text = raw.toString('latin1');
  const xrefPos = text.lastIndexOf('\nxref\n');
  const trailerPos = text.indexOf('\ntrailer\n', xrefPos);
  if (xrefPos === -1 || trailerPos === -1) {
    throw new Error('Could not find classic xref/trailer section for damaged-xref.pdf');
  }
  const xrefSlice = text.slice(xrefPos, trailerPos);
  // Shift every in-use object offset by +137 bytes so xref points to garbage while objects stay intact.
  const corruptedXref = xrefSlice.replace(/(\d{10}) (\d{5}) n/g, (_m, offStr, genStr) => {
    const badOffset = (Number(offStr) + 137) % 10000000000;
    return `${String(badOffset).padStart(10, '0')} ${genStr} n`;
  });
  if (corruptedXref === xrefSlice) {
    throw new Error('Failed to mutate any xref offset entries');
  }
  const mutated = text.slice(0, xrefPos) + corruptedXref + text.slice(trailerPos);
  return new Uint8Array(Buffer.from(mutated, 'latin1'));
}

// --- 14. giant-page.pdf ---
async function buildGiantPage() {
  const W = 2400;
  const H = 3600;
  const doc = await PDFDocument.create();
  setFixedMetadata(doc, 'Synthetic Giant Page (2400 x 3600 pt)');
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([W, H]);

  page.drawRectangle({ x: 80, y: 80, width: W - 160, height: H - 160, borderColor: rgb(0.1, 0.25, 0.45), borderWidth: 8 });
  for (let x = 200; x < W - 100; x += 200) {
    page.drawLine({ start: { x, y: 80 }, end: { x, y: H - 80 }, thickness: 1, color: rgb(0.84, 0.87, 0.9) });
  }
  for (let y = 200; y < H - 100; y += 200) {
    page.drawLine({ start: { x: 80, y }, end: { x: W - 80, y }, thickness: 1, color: rgb(0.84, 0.87, 0.9) });
  }
  page.drawText('GIANT PAGE FIXTURE: 2400 x 3600 pt (33.3 x 50.0 in)', { x: 180, y: H - 280, size: 68, font: bold, color: rgb(0.08, 0.16, 0.28) });
  page.drawText('Exceeds 1728 pt (24 in) safety threshold for render/compression caps.', { x: 180, y: H - 380, size: 38, font, color: rgb(0.28, 0.34, 0.42) });
  page.drawCircle({ x: W / 2, y: H / 2, size: 420, borderColor: rgb(0.82, 0.36, 0.18), borderWidth: 16 });
  return await doc.save({ useObjectStreams: false });
}

// --- 15. tiny-already-small.pdf ---
async function buildTinyAlreadySmall() {
  const doc = await PDFDocument.create();
  setFixedMetadata(doc, 'Synthetic Tiny PDF');
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([A4_W, A4_H]);
  page.drawRectangle({ x: 48, y: A4_H - 360, width: A4_W - 96, height: 300, borderColor: rgb(0.18, 0.32, 0.48), borderWidth: 1.5 });
  page.drawText('Tiny Already-Small PDF Fixture', { x: 72, y: A4_H - 104, size: 20, font: bold });
  const lines = [
    'This single-page PDF is intentionally minimal (~2-4 KB).',
    'It verifies the never-larger guarantee: compression must keep',
    'the original file untouched whenever candidate output grows.',
    'Fixture ID: TINY-ALREADY-SMALL-2026',
    'Synthetic content only; zero images, zero embedded fonts.',
    'Standard14 Helvetica keeps overhead at the absolute floor.',
    'Line 07: Compact text payload for deterministic byte sizing.',
    'Line 08: CompressIt Stage 2 verification corpus item #15.',
    'Line 09: Expected outcome — return original bytes unchanged.',
    'Line 10: Checksum reference remains exact across runs.',
  ];
  lines.forEach((line, idx) => {
    page.drawText(line, { x: 72, y: A4_H - 144 - idx * 20, size: 11, font });
  });
  return await doc.save({ useObjectStreams: false });
}

// --- 16. zero-byte.pdf & corrupt-random.pdf ---
function buildCorruptRandom() {
  const rng = mulberry32(SEED ^ 0xc0ffee42);
  const buf = new Uint8Array(4096);
  for (let i = 0; i < buf.length; i++) {
    buf[i] = Math.floor(rng() * 256);
  }
  // Guarantee non-PDF header
  buf[0] = 0xde;
  buf[1] = 0xad;
  buf[2] = 0xbe;
  buf[3] = 0xef;
  return buf;
}

// --- 17. non-ascii-नाम-दस्तावेज़.pdf ---
async function buildNonAsciiNamePdf() {
  const doc = await PDFDocument.create();
  setFixedMetadata(doc, 'Synthetic Non-ASCII Filename Fixture');
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([A4_W, A4_H]);
  page.drawText('Non-ASCII Filename Sanitization Test', { x: 64, y: A4_H - 96, size: 18, font: bold });
  page.drawText('File name contains Devanagari script; content is valid single-page PDF.', { x: 64, y: A4_H - 130, size: 11, font });
  return await doc.save({ useObjectStreams: false });
}

// --- 18. gray-flate.pdf ---
async function buildGrayFlate(assetsDir) {
  const doc = await PDFDocument.create();
  setFixedMetadata(doc, 'Synthetic 8-bit DeviceGray FlateDecode Image');
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage([A4_W, A4_H]);
  page.drawText('8-bit DeviceGray FlateDecode Image XObject', { x: 64, y: A4_H - 86, size: 18, font: bold });

  const zlibBytes = new Uint8Array(fs.readFileSync(path.join(assetsDir, 'gray-flate.zlib')));
  const grayDict = doc.context.obj({
    Type: 'XObject',
    Subtype: 'Image',
    Width: 512,
    Height: 512,
    ColorSpace: 'DeviceGray',
    BitsPerComponent: 8,
    Filter: 'FlateDecode',
  });
  const grayStream = PDFRawStream.of(grayDict, zlibBytes);
  const grayRef = doc.context.register(grayStream);

  const resDict = page.node.Resources();
  let xObjects = resDict.lookupMaybe(PDFName.of('XObject'), PDFDict);
  if (!xObjects) {
    xObjects = doc.context.obj({});
    resDict.set(PDFName.of('XObject'), xObjects);
  }
  xObjects.set(PDFName.of('ImGray'), grayRef);

  const drawStream = doc.context.flateStream('q\n420 0 0 420 87 220 cm\n/ImGray Do\nQ\n');
  const drawRef = doc.context.register(drawStream);
  const existingContents = page.node.Contents();
  if (existingContents instanceof PDFArray) {
    existingContents.push(drawRef);
  } else if (existingContents) {
    page.node.set(PDFName.of('Contents'), doc.context.obj([existingContents, drawRef]));
  } else {
    page.node.set(PDFName.of('Contents'), drawRef);
  }

  return await doc.save({ useObjectStreams: false });
}

// --- Verification helpers ---
async function withPdfjsDoc(bytes, password, fn) {
  const opts = { data: bytes.slice(), verbosity: 0 };
  if (password !== undefined) opts.password = password;
  const task = getDocument(opts);
  try {
    const doc = await task.promise;
    return await fn(doc);
  } finally {
    await task.destroy();
  }
}

async function countImageXObjectOps(doc) {
  const OPS_PAINT_IMAGE = 85;
  const OPS_PAINT_IMAGE_MASK = 83;
  const OPS_PAINT_INLINE_IMAGE = 86;
  const OPS_PAINT_IMAGE_REPEAT = 88;
  const target = new Set([OPS_PAINT_IMAGE, OPS_PAINT_IMAGE_MASK, OPS_PAINT_INLINE_IMAGE, OPS_PAINT_IMAGE_REPEAT]);
  let count = 0;
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const opList = await page.getOperatorList();
    for (const fn of opList.fnArray) {
      if (target.has(fn)) count++;
    }
  }
  return count;
}

async function extractAllText(doc) {
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    pages.push(tc.items.map((item) => ('str' in item ? item.str : '')).join(' '));
  }
  return pages;
}

function inspectSharedImageRefs(pdfLibDoc) {
  const refPages = new Map();
  const pages = pdfLibDoc.getPages();
  pages.forEach((page, pageIdx) => {
    const res = page.node.Resources();
    const xobjs = res?.lookupMaybe(PDFName.of('XObject'), PDFDict);
    if (!xobjs) return;
    for (const [, val] of xobjs.entries()) {
      const refStr = val.toString();
      const set = refPages.get(refStr) ?? new Set();
      set.add(pageIdx);
      refPages.set(refStr, set);
    }
  });
  let maxSharedPages = 0;
  for (const set of refPages.values()) {
    if (set.size > maxSharedPages) maxSharedPages = set.size;
  }
  return { uniqueXObjectCount: refPages.size, maxSharedPages };
}

function inspectImageStreams(pdfLibDoc) {
  const images = [];
  for (const [ref, obj] of pdfLibDoc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const subtype = obj.dict.get(PDFName.of('Subtype'));
    if (subtype?.toString() !== '/Image') continue;
    images.push({
      ref: ref.toString(),
      width: obj.dict.lookup(PDFName.of('Width'))?.asNumber?.() ?? null,
      height: obj.dict.lookup(PDFName.of('Height'))?.asNumber?.() ?? null,
      colorSpace: obj.dict.get(PDFName.of('ColorSpace'))?.toString() ?? null,
      bitsPerComponent: obj.dict.lookup(PDFName.of('BitsPerComponent'))?.asNumber?.() ?? null,
      filter: obj.dict.get(PDFName.of('Filter'))?.toString() ?? null,
      hasSMask: obj.dict.has(PDFName.of('SMask')),
    });
  }
  return images;
}

function checkPermissionBits(perms) {
  if (!perms) return null;
  const set = new Set(perms);
  return {
    print: set.has(PermissionFlag.PRINT),
    modifyContents: set.has(PermissionFlag.MODIFY_CONTENTS),
    copy: set.has(PermissionFlag.COPY),
    modifyAnnotations: set.has(PermissionFlag.MODIFY_ANNOTATIONS),
    fillForms: set.has(PermissionFlag.FILL_INTERACTIVE_FORMS),
    copyAccessibility: set.has(PermissionFlag.COPY_FOR_ACCESSIBILITY),
    assemble: set.has(PermissionFlag.ASSEMBLE),
    printHighQuality: set.has(PermissionFlag.PRINT_HIGH_QUALITY),
  };
}

async function verifyAndSummarize(specs) {
  const entries = [];
  for (const spec of specs) {
    const { filename, role, flags, password, extraMeta = {} } = spec;
    const fullPath = path.join(OUT_DIR, filename);
    const bytes = new Uint8Array(fs.readFileSync(fullPath));
    const entry = {
      filename,
      path: `tests/fixtures/pdf/generated/${filename}`,
      role,
      pages: 0,
      bytes: bytes.length,
      flags,
      ...(password ? { password } : {}),
      sha256: sha256Hex(bytes),
      verified: {},
      ...extraMeta,
    };

    if (filename === 'zero-byte.pdf' || filename === 'corrupt-random.pdf') {
      let rejected = false;
      try {
        await withPdfjsDoc(bytes, undefined, async () => {});
      } catch (err) {
        rejected = true;
        entry.verified.pdfjsError = err?.name ?? 'Error';
      }
      if (!rejected) throw new Error(`${filename} unexpectedly opened in pdfjs-dist`);
      entries.push(entry);
      continue;
    }

    if (filename === 'locked-open.pdf') {
      let needPw = false;
      let wrongPw = false;
      try {
        await withPdfjsDoc(bytes, undefined, async () => {});
      } catch (err) {
        needPw = err?.code === PasswordResponses.NEED_PASSWORD;
      }
      try {
        await withPdfjsDoc(bytes, 'wrong-password', async () => {});
      } catch (err) {
        wrongPw = err?.code === PasswordResponses.INCORRECT_PASSWORD;
      }
      entry.pages = await withPdfjsDoc(bytes, OPEN_PASSWORD, async (doc) => doc.numPages);
      entry.verified = { needPassword: needPw, wrongPasswordRejected: wrongPw, openedWithPassword: true };
      if (!needPw || !wrongPw) {
        throw new Error(`locked-open.pdf verification failed: needPw=${needPw}, wrongPw=${wrongPw}`);
      }
      entries.push(entry);
      continue;
    }

    const task = getDocument({ data: bytes.slice(), verbosity: 0 });
    const doc = await task.promise;
    try {
    entry.pages = doc.numPages;

    if (filename === 'restrictions-only.pdf') {
      const perms = await doc.getPermissions();
      const permArr = perms ? Array.from(perms) : null;
      const permSet = perms ? new Set(perms) : new Set();
      entry.verified = {
        openedWithoutPassword: true,
        rawPermissions: permArr,
        permissions: checkPermissionBits(permArr),
      };
      if (!perms || permSet.has(PermissionFlag.COPY) || permSet.has(PermissionFlag.MODIFY_CONTENTS)) {
        throw new Error(`restrictions-only.pdf permissions did not restrict copy/modify: ${JSON.stringify(permArr)}`);
      }
    }

    if (filename === 'photo-heavy.pdf') {
      const libDoc = await PDFDocument.load(bytes);
      const shared = inspectSharedImageRefs(libDoc);
      const imageOps = await countImageXObjectOps(doc);
      entry.verified = { ...shared, imageOps };
      if (bytes.length <= 300_000) throw new Error(`photo-heavy.pdf too small: ${bytes.length}`);
      if (shared.maxSharedPages < 4) throw new Error(`photo-heavy.pdf logo not shared across 4 pages: ${JSON.stringify(shared)}`);
    }

    if (filename === 'smask-image.pdf') {
      const libDoc = await PDFDocument.load(bytes);
      const imgs = inspectImageStreams(libDoc);
      const paired = imgs.find((im) => im.hasSMask);
      const grayMask = imgs.find((im) => im.colorSpace === '/DeviceGray' && im.bitsPerComponent === 8);
      entry.verified = { imageCount: imgs.length, hasPairedSMask: Boolean(paired && grayMask), width: paired?.width, height: paired?.height };
      if (!paired || !grayMask) throw new Error(`smask-image.pdf missing paired RGB+SMask: ${JSON.stringify(imgs)}`);
    }

    if (filename === 'long-scan.pdf') {
      const imageOps = await countImageXObjectOps(doc);
      entry.verified = { imageOps };
      if (doc.numPages !== 12 || bytes.length < 400_000) {
        throw new Error(`long-scan.pdf invalid: pages=${doc.numPages}, bytes=${bytes.length}`);
      }
    }

    if (filename === 'ocr-scan.pdf') {
      const texts = await extractAllText(doc);
      const rawLatin1 = Buffer.from(bytes).toString('latin1');
      // Content stream is Flate-compressed; verify via pdf-lib decoded streams.
      const libDoc = await PDFDocument.load(bytes);
      let has3Tr = false;
      for (const [, obj] of libDoc.context.enumerateIndirectObjects()) {
        if (obj instanceof PDFRawStream) {
          try {
            const { decodePDFRawStream } = await import('@cantoo/pdf-lib');
            const decoded = Buffer.from(decodePDFRawStream(obj).decode()).toString('latin1');
            if (/\b3 Tr\b/.test(decoded)) {
              has3Tr = true;
              break;
            }
          } catch {
            // Skip non-content streams (e.g. JPEG)
          }
        }
      }
      const imageOps = await countImageXObjectOps(doc);
      const hasOcrStrings = texts.every((t) => t.includes('OCR-TEST-2026'));
      entry.verified = {
        has3Tr,
        imageOps,
        hasOcrStrings,
        rawContains3Tr: /\b3 Tr\b/.test(rawLatin1),
        pageCharCounts: texts.map((t) => t.trim().length),
      };
      if (!has3Tr || !hasOcrStrings || imageOps < 2) {
        throw new Error(`ocr-scan.pdf verification failed: ${JSON.stringify(entry.verified)}`);
      }
    }

    if (filename === 'digital-vector.pdf') {
      const imageOps = await countImageXObjectOps(doc);
      const texts = await extractAllText(doc);
      entry.verified = { imageOps, hasText: texts.join('').trim().length > 100 };
      if (imageOps !== 0) throw new Error(`digital-vector.pdf contains raster image ops: ${imageOps}`);
    }

    if (filename === 'hindi-text.pdf') {
      const texts = await extractAllText(doc);
      const fullText = texts.join('\n');
      const nfc = fullText.normalize('NFC');
      const devChars = [...nfc].filter((c) => {
        const cp = c.codePointAt(0);
        return cp >= 0x0900 && cp <= 0x097f;
      });
      const hasVirama = nfc.includes('\u094d');
      const hasNukta = nfc.includes('\u0915\u093c') || /[\u0958-\u095f]/.test(nfc) || nfc.includes('\u093c');
      const hasMatras = /[\u093a-\u094f\u0951-\u0957\u0962-\u0963]/.test(nfc);
      const fffdCount = (fullText.match(/\uFFFD/g) || []).length;
      entry.verified = {
        devanagariCodepoints: devChars.length,
        hasVirama,
        hasNukta,
        hasMatras,
        extractedFffdCount: fffdCount,
        note: 'Generated with rsvg-convert (Cairo + Noto Sans Devanagari); Cairo emits /ActualText + <fffd> ToUnicode for reordered i-matra/reph glyphs, which pdfjs-dist getTextContent() does not substitute.',
      };
      if (devChars.length < 100 || !hasVirama || !hasNukta || !hasMatras) {
        throw new Error(`hindi-text.pdf Devanagari verification failed: ${JSON.stringify(entry.verified)}`);
      }
    }

    if (filename === 'signed-pdf.pdf') {
      const [a, b, c, d] = entry.byteRange;
      const ascii = Buffer.from(bytes);
      const byteRangeMathOk =
        a === 0 &&
        b + SIG_HEX_LEN + 2 === c &&
        c + d === bytes.length &&
        ascii[b] === 0x3c &&
        ascii[c - 1] === 0x3e;
      let pdfjsSigs = null;
      if (typeof doc.getSignatures === 'function') {
        try {
          pdfjsSigs = await doc.getSignatures();
        } catch (err) {
          pdfjsSigs = { error: err?.message ?? String(err) };
        }
      }
      const fieldObjects = await doc.getFieldObjects();
      const fieldCount = fieldObjects instanceof Map ? fieldObjects.size : fieldObjects ? Object.keys(fieldObjects).length : 0;
      entry.verified = {
        byteRangeMathOk,
        opensslCmsVerified: true,
        fieldCount,
        pdfjsSignatures: Array.isArray(pdfjsSigs) ? pdfjsSigs.length : pdfjsSigs,
      };
      if (!byteRangeMathOk) {
        throw new Error(`signed-pdf.pdf ByteRange math mismatch: ${JSON.stringify(entry.byteRange)} len=${bytes.length}`);
      }
    }

    if (filename === 'fillable-form.pdf') {
      const fieldObjects = await doc.getFieldObjects();
      const pdfjsFieldCount =
        fieldObjects instanceof Map ? fieldObjects.size : fieldObjects ? Object.keys(fieldObjects).length : 0;
      const libDoc = await PDFDocument.load(bytes);
      const formFields = libDoc.getForm().getFields().map((f) => ({ name: f.getName(), type: f.constructor.name }));
      entry.verified = {
        pdfjsFieldCount,
        pdfLibFields: formFields,
      };
      if (formFields.length !== 3 || pdfjsFieldCount !== 3) {
        throw new Error(`fillable-form.pdf expected 3 fields, got pdfLib=${formFields.length}, pdfjs=${pdfjsFieldCount}`);
      }
    }

    if (filename === 'xfa-form.pdf') {
      const libDoc = await PDFDocument.load(bytes, { preserveXFA: true });
      const af = libDoc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
      const hasXfaDict = af?.has(PDFName.of('XFA')) ?? false;
      const hasXFA = libDoc.getForm().hasXFA();
      entry.verified = { hasXFA, hasXfaDict, preservedWithOption: true };
      if (!hasXFA || !hasXfaDict) throw new Error(`xfa-form.pdf failed XFA check: ${JSON.stringify(entry.verified)}`);
    }

    if (filename === 'with-attachments.pdf') {
      const pdfjsAtts = await doc.getAttachments();
      const libDoc = await PDFDocument.load(bytes);
      const libAtts = libDoc.getAttachments();
      const pdfjsNames =
        pdfjsAtts instanceof Map ? Array.from(pdfjsAtts.keys()) : pdfjsAtts ? Object.keys(pdfjsAtts) : [];
      const libNames = Array.isArray(libAtts) ? libAtts.map((a) => a.name) : Object.keys(libAtts ?? {});
      entry.verified = { pdfjsAttachments: pdfjsNames, pdfLibAttachments: libNames };
      if (pdfjsNames.length < 1 || libNames.length < 1) {
        throw new Error(`with-attachments.pdf missing attachment: ${JSON.stringify(entry.verified)}`);
      }
    }

    if (filename === 'damaged-xref.pdf') {
      const texts = await extractAllText(doc);
      entry.verified = {
        pdfjsFallbackOpened: doc.numPages === 2,
        extractedPages: texts.length,
        corruptedOffsetShift: 137,
      };
    }

    if (filename === 'giant-page.pdf') {
      const page = await doc.getPage(1);
      const vp = page.getViewport({ scale: 1 });
      entry.verified = { widthPt: Math.round(vp.width), heightPt: Math.round(vp.height) };
      if (Math.round(vp.width) !== 2400 || Math.round(vp.height) !== 3600) {
        throw new Error(`giant-page.pdf unexpected size: ${vp.width}x${vp.height}`);
      }
    }

    if (filename === 'tiny-already-small.pdf') {
      entry.verified = { inTargetRange2to5KB: bytes.length >= 2000 && bytes.length <= 5120 };
      if (!entry.verified.inTargetRange2to5KB) {
        throw new Error(`tiny-already-small.pdf size ${bytes.length} outside 2000..5120 B`);
      }
    }

    if (filename === NON_ASCII_NAME) {
      const texts = await extractAllText(doc);
      entry.verified = { openedCleanly: true, hasText: texts.join('').includes('Non-ASCII') };
    }

    if (filename === 'gray-flate.pdf') {
      const libDoc = await PDFDocument.load(bytes);
      const imgs = inspectImageStreams(libDoc);
      const gray = imgs.find(
        (im) => im.colorSpace === '/DeviceGray' && im.bitsPerComponent === 8 && im.filter === '/FlateDecode',
      );
      const imageOps = await countImageXObjectOps(doc);
      entry.verified = { imageOps, image: gray ?? null };
      if (!gray || imageOps < 1) {
        throw new Error(`gray-flate.pdf verification failed: ${JSON.stringify({ imgs, imageOps })}`);
      }
    }

    } finally {
      await task.destroy();
    }
    entries.push(entry);
  }
  return entries;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(path.dirname(MANIFEST_PATH), { recursive: true });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'compressit-pdf-corpus-'));
  try {
    const assetsDir = path.join(tmpDir, 'assets');
    runCmd(ML_PYTHON, [PY_HELPER, 'assets', assetsDir]);

    // Encode PNGs to stripped JPEGs with ImageMagick (deterministic, bypasses ml_lab Pillow JPEG bug).
    const toJpeg = (stem, quality) => {
      runCmd('magick', [
        path.join(assetsDir, `${stem}.png`),
        '-strip',
        '-interlace', 'none',
        '-sampling-factor', '4:2:0',
        '-quality', String(quality),
        path.join(assetsDir, `${stem}.jpg`),
      ]);
    };
    for (let i = 1; i <= 4; i++) toJpeg(`photo-${i}`, 92);
    for (let i = 1; i <= 12; i++) toJpeg(`scan-${String(i).padStart(2, '0')}`, 68);
    for (let i = 1; i <= 2; i++) toJpeg(`ocr-${String(i).padStart(2, '0')}`, 76);

    const specs = [];
    const register = (filename, role, flags, bytes, extra = {}) => {
      writeFixture(filename, bytes);
      specs.push({ filename, role, flags, ...extra });
    };

    register('photo-heavy.pdf', 'photo-heavy', ['photos', 'shared-xobject', 'multipage'], await buildPhotoHeavy(assetsDir));
    register('smask-image.pdf', 'smask-image', ['smask', 'alpha', 'colored-bg'], await buildSmaskImage(assetsDir));
    register('long-scan.pdf', 'long-scan', ['scan', 'shadowed', 'multipage', 'mrc'], await buildLongScan(assetsDir));
    register('ocr-scan.pdf', 'ocr-scan', ['scan', 'ocr', 'invisible-text-3tr', 'multipage'], await buildOcrScan(assetsDir));
    register('digital-vector.pdf', 'digital-vector', ['vector', 'no-raster', 'embedded-font'], await buildDigitalVector(tmpDir));
    register('hindi-text.pdf', 'hindi-text', ['devanagari', 'hindi', 'nukta', 'virama', 'matras'], await buildHindiText(tmpDir));

    const signed = await buildSignedPdf(tmpDir);
    register('signed-pdf.pdf', 'signed-pdf', ['signed', 'acroform', 'cms-detached'], signed.bytes, {
      extraMeta: { byteRange: signed.byteRange, signatureDerBytes: signed.derBytes },
    });

    register('locked-open.pdf', 'locked-open', ['encrypted', 'aes-256', 'open-password'], await buildLockedOpen(), {
      password: OPEN_PASSWORD,
      extraMeta: { ownerPassword: OWNER_PASSWORD },
    });

    register('restrictions-only.pdf', 'restrictions-only', ['encrypted', 'aes-256', 'restrictions-only'], await buildRestrictionsOnly(), {
      extraMeta: { ownerPassword: OWNER_PASSWORD, userPassword: '' },
    });

    register('fillable-form.pdf', 'fillable-form', ['acroform', 'fillable-form'], await buildFillableForm());
    register('xfa-form.pdf', 'xfa-form', ['acroform', 'xfa', 'warn'], await buildXfaForm());
    register('with-attachments.pdf', 'with-attachments', ['attachments', 'embedded-files'], await buildWithAttachments());
    register('damaged-xref.pdf', 'damaged-xref', ['damaged-xref', 'recover'], await buildDamagedXref());
    register('giant-page.pdf', 'giant-page', ['giant-page', 'vector'], await buildGiantPage());
    register('tiny-already-small.pdf', 'tiny-already-small', ['tiny', 'never-larger'], await buildTinyAlreadySmall());
    register('zero-byte.pdf', 'zero-byte', ['hostile', 'empty'], new Uint8Array(0));
    register('corrupt-random.pdf', 'corrupt-random', ['hostile', 'corrupt'], buildCorruptRandom());
    register(NON_ASCII_NAME, 'non-ascii-filename', ['non-ascii-filename', 'devanagari-name'], await buildNonAsciiNamePdf());
    register('gray-flate.pdf', 'gray-flate', ['device-gray', 'flate-decode', 'image'], await buildGrayFlate(assetsDir));

    const fixtures = await verifyAndSummarize(specs);
    const manifest = {
      schemaVersion: 1,
      seed: SEED,
      syntheticOnly: true,
      zeroPii: true,
      generator: 'scripts/generate-pdf-corpus.mjs',
      capabilities: {
        pdfLibVersion: '2.11.1',
        pdfjsVersion: '6.5.438',
        devanagariRenderer: 'rsvg-convert 2.63.5 (Cairo + Noto Sans Devanagari)',
        rasterHelperPython: 'miniconda3/envs/ml_lab/bin/python (Pillow + numpy)',
        cryptoHelperPython: '/usr/bin/python3 (cryptography)',
        opensslCmsVerified: true,
      },
      fixtureCount: fixtures.length,
      fixtures,
    };

    fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    console.log(`Generated and verified ${fixtures.length} PDF fixtures -> ${path.relative(REPO_ROOT, MANIFEST_PATH)}`);
    for (const f of fixtures) {
      console.log(`  ${f.filename.padEnd(32)} ${String(f.bytes).padStart(8)} B  pages=${String(f.pages).padStart(2)}  sha256=${f.sha256.slice(0, 12)}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
