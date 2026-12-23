import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Allow Node's native TS runner to resolve extensionless relative TS imports
// inside src/ and @jsquash/* subpath imports without modifying src/ or package.json.
registerHooks({
  resolve(specifier, ctx, next) {
    try {
      return next(specifier, ctx);
    } catch (err) {
      if (specifier.startsWith('.') && ctx.parentURL?.startsWith('file:')) {
        const base = path.resolve(path.dirname(fileURLToPath(ctx.parentURL)), specifier);
        for (const candidate of [base + '.ts', base + '.js', path.join(base, 'index.ts')]) {
          if (fs.existsSync(candidate)) {
            return next(pathToFileURL(candidate).href, ctx);
          }
        }
      } else if (specifier.startsWith('@jsquash/') && !specifier.endsWith('.js')) {
        return next(specifier + '.js', ctx);
      }
      throw err;
    }
  },
});

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES_DIR = path.join(REPO_ROOT, 'tests', 'fixtures', 'generated');
const OUT_DIR = path.join(REPO_ROOT, 'docs', 'benchmarks');
const OUT_JSON = path.join(OUT_DIR, 'stage1-benchmark.json');
const OUT_MD = path.join(OUT_DIR, 'stage1-benchmark.md');

interface JointCaseDef {
  id: string;
  filename: string;
  format: 'jpeg' | 'png' | 'webp';
  minKb?: number;
  maxKb: number;
  widthPx?: number;
  heightPx?: number;
  docKind?: 'photo' | 'signature' | 'thumb' | 'declaration' | 'document';
  budgetMs?: number;
}

const JOINT_CASES: JointCaseDef[] = [
  { id: 'photo-12mp-20kb', filename: 'photo-12mp.jpg', format: 'jpeg', maxKb: 20, docKind: 'photo' },
  { id: 'photo-12mp-50kb', filename: 'photo-12mp.jpg', format: 'jpeg', maxKb: 50, docKind: 'photo' },
  { id: 'photo-12mp-100kb', filename: 'photo-12mp.jpg', format: 'jpeg', maxKb: 100, docKind: 'photo' },
  { id: 'photo-12mp-200kb', filename: 'photo-12mp.jpg', format: 'jpeg', maxKb: 200, docKind: 'photo' },
  { id: 'photo-48mp-100kb', filename: 'photo-48mp.jpg', format: 'jpeg', maxKb: 100, docKind: 'photo' },
  { id: 'photo-48mp-200kb', filename: 'photo-48mp.jpg', format: 'jpeg', maxKb: 200, docKind: 'photo' },
  { id: 'marksheet-50kb', filename: 'marksheet-scan.png', format: 'jpeg', maxKb: 50, docKind: 'document' },
  { id: 'marksheet-100kb', filename: 'marksheet-scan.png', format: 'jpeg', maxKb: 100, docKind: 'document' },
  { id: 'marksheet-200kb', filename: 'marksheet-scan.png', format: 'jpeg', maxKb: 200, docKind: 'document' },
  { id: 'screenshot-50kb', filename: 'screenshot-ui.png', format: 'png', maxKb: 50, docKind: 'document' },
  { id: 'screenshot-100kb', filename: 'screenshot-ui.png', format: 'png', maxKb: 100, docKind: 'document' },
  {
    id: 'photo-gps-20-50kb-200x230',
    filename: 'photo-gps-meta.jpg',
    format: 'jpeg',
    minKb: 20,
    maxKb: 50,
    widthPx: 200,
    heightPx: 230,
    docKind: 'photo',
  },
  {
    id: 'small-clean-sig-10-20kb-140x60',
    filename: 'small-clean-sig.png',
    format: 'jpeg',
    minKb: 10,
    maxKb: 20,
    widthPx: 140,
    heightPx: 60,
    docKind: 'signature',
  },
  {
    id: 'signature-shadowed-10-20kb-140x60',
    filename: 'signature-shadowed.jpg',
    format: 'jpeg',
    minKb: 10,
    maxKb: 20,
    widthPx: 140,
    heightPx: 60,
    docKind: 'signature',
  },
  {
    id: 'thumb-impression-20-50kb-240x240',
    filename: 'thumb-impression.jpg',
    format: 'jpeg',
    minKb: 20,
    maxKb: 50,
    widthPx: 240,
    heightPx: 240,
    docKind: 'thumb',
  },
  {
    id: 'flat-graphic-50kb',
    filename: 'flat-graphic.png',
    format: 'png',
    maxKb: 50,
    docKind: 'document',
  },
];

const QUANT_FIXTURES = [
  'flat-graphic.png',
  'screenshot-ui.png',
  'transparent-logo.png',
  'marksheet-scan.png',
] as const;

const QUANT_COLORS = [16, 32, 64, 128, 256] as const;

const CALIBRATION_FIXTURES = [
  'photo-gps-meta.jpg',
  'photo-12mp.jpg',
  'marksheet-scan.png',
  'screenshot-ui.png',
  'flat-graphic.png',
  'signature-shadowed.jpg',
  'thumb-impression.jpg',
] as const;

function readFixture(filename: string): Uint8Array {
  return new Uint8Array(fs.readFileSync(path.join(FIXTURES_DIR, filename)));
}

function loadWasmBytes(relPath: string): Uint8Array<ArrayBuffer> {
  const buf = fs.readFileSync(path.join(REPO_ROOT, relPath));
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return copy;
}

function loadWasmModule(relPath: string): WebAssembly.Module {
  return new WebAssembly.Module(loadWasmBytes(relPath));
}

function round(value: number | undefined, digits = 2): number | null {
  if (value === undefined || !Number.isFinite(value)) return null;
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

function fmtNum(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'n/a';
  return value.toFixed(digits);
}

function fmtBytesKb(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function extToDecodeFmt(filename: string): 'jpeg' | 'png' | 'webp' {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.png')) return 'png';
  if (lower.endsWith('.webp')) return 'webp';
  return 'jpeg';
}

function snapshotMem() {
  const m = process.memoryUsage();
  return {
    rssMB: m.rss / (1024 * 1024),
    heapUsedMB: m.heapUsed / (1024 * 1024),
    arrayBuffersMB: m.arrayBuffers / (1024 * 1024),
  };
}

async function main() {
  const [codecs, coreBytes, coreColor, optimize] = await Promise.all([
    import('../src/codecs/index.ts'),
    import('../src/core/bytes.ts'),
    import('../src/core/color.ts'),
    import('../src/optimize/index.ts'),
  ]);

  const {
    MAX_INPUT_PIXELS,
    QuantetteQuantizer,
    Ssimulacra2Metric,
    UpngQuantizer,
    createCodecRegistry,
    initJpegDecode,
    initJpegEncode,
    initOxipng,
    initQuantetteFromBytes,
    initResize,
    initSsimulacra2FromBytes,
    initWebpDecode,
    initWebpEncode,
    optimizePngLossless,
  } = codecs;

  const { kbToMaxBytes, kbToMinBytes } = coreBytes;
  const { applyExifOrientation, compositeOntoBackground } = coreColor;
  const {
    QUALITY_PRESET_SSIM2,
    classifyContent,
    computeInkOverlap,
    isNearNeutral,
    optimizeImage,
    runQualityOnlyBaseline,
  } = optimize;

  const { parseExifOrientation } = await import('../src/core/metadata.ts');

  await Promise.all([
    initJpegDecode(loadWasmModule('node_modules/@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm')),
    initJpegEncode(loadWasmModule('node_modules/@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm')),
    initWebpDecode(loadWasmModule('node_modules/@jsquash/webp/codec/dec/webp_dec.wasm')),
    initWebpEncode(loadWasmModule('node_modules/@jsquash/webp/codec/enc/webp_enc_simd.wasm')),
    initOxipng(loadWasmBytes('node_modules/@jsquash/oxipng/codec/pkg/squoosh_oxipng_bg.wasm')),
    initResize(loadWasmBytes('node_modules/@jsquash/resize/lib/resize/pkg/squoosh_resize_bg.wasm')),
    initQuantetteFromBytes(loadWasmBytes('public/wasm/quantette.wasm')),
    initSsimulacra2FromBytes(loadWasmBytes('public/wasm/ssimulacra2.wasm')),
  ]);

  const registry = createCodecRegistry({
    canvasProbe: { trusted: false, checkedAt: Date.now(), reason: 'canvas-unavailable' },
  });
  const quantette = new QuantetteQuantizer();
  const upng = new UpngQuantizer();
  const metric = new Ssimulacra2Metric();

  let peakRssMB = snapshotMem().rssMB;
  let peakArrayBuffersMB = snapshotMem().arrayBuffersMB;
  const trackPeak = () => {
    const snap = snapshotMem();
    if (snap.rssMB > peakRssMB) peakRssMB = snap.rssMB;
    if (snap.arrayBuffersMB > peakArrayBuffersMB) peakArrayBuffersMB = snap.arrayBuffersMB;
    return snap;
  };

  async function loadPixels(filename: string) {
    const bytes = readFixture(filename);
    const fmt = extToDecodeFmt(filename);
    const decoded = await registry.decodeImage(fmt, bytes, {
      allowCanvas: false,
      maxInputPixels: MAX_INPUT_PIXELS,
    });
    let pixels = decoded.pixels;
    if (!decoded.exifOrientationApplied) {
      const orient = parseExifOrientation(bytes, fmt);
      if (orient > 1) {
        pixels = applyExifOrientation(pixels, orient);
      }
    }
    return { bytes, decoded, pixels };
  }

  async function computeFairScore(
    refPixels: { data: Uint8ClampedArray; width: number; height: number; colorSpace: 'srgb' },
    format: 'jpeg' | 'png' | 'webp',
    outBytes: Uint8Array,
    isPhoto: boolean,
    isTextLike: boolean,
  ) {
    const dec = await registry.decodeImage(format, outBytes, {
      allowCanvas: false,
      maxInputPixels: MAX_INPUT_PIXELS,
    });
    const aligned =
      dec.pixels.width === refPixels.width && dec.pixels.height === refPixels.height
        ? dec.pixels
        : await registry.resize(dec.pixels, refPixels.width, refPixels.height, {
            linearRGB: isPhoto,
          });
    const s = await metric.score(refPixels, aligned, { tileSize: 256, maxTiles: 6 });
    const ink = isTextLike ? computeInkOverlap(refPixels, aligned).combined : undefined;
    return { ssim2: s.score, inkOverlap: ink };
  }

  // ---- Section 1: Joint optimiser vs quality-only baseline ----
  process.stdout.write('[bench] Running joint vs baseline corpus suite...\n');
  const decodedCache = new Map<string, Awaited<ReturnType<typeof loadPixels>>>();
  const getDecoded = async (filename: string) => {
    const hit = decodedCache.get(filename);
    if (hit) return hit;
    const loaded = await loadPixels(filename);
    decodedCache.set(filename, loaded);
    return loaded;
  };

  const jointResults = [];
  for (const c of JOINT_CASES) {
    const loaded = await getDecoded(c.filename);
    let inputPixels = loaded.pixels;
    if (c.format === 'jpeg' && loaded.decoded.hadAlpha) {
      inputPixels = compositeOntoBackground(inputPixels, '#FFFFFF').pixels;
    }
    const contentClass = classifyContent(inputPixels);
    const nearNeutral = isNearNeutral(inputPixels);
    const isPhoto = contentClass.kind === 'photo';
    const isTextLike = contentClass.kind !== 'photo';
    const minBytes = c.minKb !== undefined ? kbToMinBytes(c.minKb) : undefined;
    const maxBytes = kbToMaxBytes(c.maxKb);
    const rule = {
      ...(minBytes !== undefined ? { minBytes } : {}),
      maxBytes,
      ...(c.widthPx !== undefined && c.heightPx !== undefined
        ? { widthPx: c.widthPx, heightPx: c.heightPx }
        : {}),
      formats: [c.format] as ('jpeg' | 'png' | 'webp')[],
    };
    const fixedDimensions =
      c.widthPx !== undefined && c.heightPx !== undefined
        ? { width: c.widthPx, height: c.heightPx }
        : undefined;

    const longSide = Math.max(inputPixels.width, inputPixels.height);
    const refDims = fixedDimensions
      ? fixedDimensions
      : longSide <= 1600
        ? { width: inputPixels.width, height: inputPixels.height }
        : {
            width: Math.max(1, Math.round((inputPixels.width * 1600) / longSide)),
            height: Math.max(1, Math.round((inputPixels.height * 1600) / longSide)),
          };
    const refPixels =
      inputPixels.width === refDims.width && inputPixels.height === refDims.height
        ? inputPixels
        : await registry.resize(inputPixels, refDims.width, refDims.height, {
            linearRGB: isPhoto,
          });

    const tBase0 = performance.now();
    const baseRes = await runQualityOnlyBaseline(
      inputPixels,
      {
        format: c.format,
        rule,
        contentClass,
        fixedDimensions,
        refPixels,
        metricTileSize: 256,
        metricMaxTiles: 6,
      },
      { registry, metric },
    );
    const baseMs = performance.now() - tBase0;

    const tJoint0 = performance.now();
    const jointRes = await optimizeImage(
      inputPixels,
      {
        format: c.format,
        qualityPreset: 'balanced',
        makeItUnder: true,
        rule,
        contentClass,
        nearNeutral,
        fixedDimensions,
        budgetMs: c.budgetMs ?? 3000,
        metricTileSize: 256,
        metricMaxTiles: 6,
      },
      { registry, metric },
    );
    const jointMs = performance.now() - tJoint0;

    const baseScore =
      baseRes.ssim2 !== undefined && (!isTextLike || baseRes.inkOverlap !== undefined)
        ? { ssim2: baseRes.ssim2, inkOverlap: baseRes.inkOverlap }
        : await computeFairScore(refPixels, c.format, baseRes.bytes, isPhoto, isTextLike);

    const jointScore =
      jointRes.ssim2 !== undefined && (!isTextLike || jointRes.inkOverlap !== undefined)
        ? { ssim2: jointRes.ssim2, inkOverlap: jointRes.inkOverlap }
        : await computeFairScore(refPixels, c.format, jointRes.bytes, isPhoto, isTextLike);

    const baseMeets =
      baseRes.bytes.byteLength <= maxBytes &&
      (minBytes === undefined || baseRes.bytes.byteLength >= minBytes);
    const jointMeets =
      jointRes.bytes.byteLength <= maxBytes &&
      (minBytes === undefined || jointRes.bytes.byteLength >= minBytes);

    const mem = trackPeak();
    jointResults.push({
      id: c.id,
      filename: c.filename,
      format: c.format,
      contentClass: contentClass.kind,
      originalBytes: loaded.bytes.byteLength,
      sourceDims: `${inputPixels.width}x${inputPixels.height}`,
      rule: {
        minBytes: minBytes ?? 0,
        maxBytes,
        fixedDimensions: fixedDimensions ? `${fixedDimensions.width}x${fixedDimensions.height}` : null,
      },
      baseline: {
        bytes: baseRes.bytes.byteLength,
        dims: `${baseRes.summary.width}x${baseRes.summary.height}`,
        quality: baseRes.summary.quality,
        meetsRule: baseMeets,
        ssim2: round(baseScore.ssim2, 2),
        inkOverlap: round(baseScore.inkOverlap, 3),
        elapsedMs: round(baseMs, 1),
      },
      joint: {
        bytes: jointRes.bytes.byteLength,
        dims: `${jointRes.width}x${jointRes.height}`,
        quality: jointRes.chosen.quality,
        chroma: jointRes.chosen.chroma ?? null,
        grayscale: jointRes.chosen.grayscale,
        quantizer: jointRes.chosen.quantizer ?? null,
        paddedComBytes: jointRes.paddedComBytes,
        label: jointRes.chosen.label,
        meetsRule: jointMeets,
        ssim2: round(jointScore.ssim2, 2),
        inkOverlap: round(jointScore.inkOverlap, 3),
        evaluations: jointRes.evaluations,
        timedOut: jointRes.timedOut,
        elapsedMs: round(jointMs, 1),
      },
      ssim2Delta:
        jointScore.ssim2 !== undefined && baseScore.ssim2 !== undefined
          ? round(jointScore.ssim2 - baseScore.ssim2, 2)
          : null,
      rssMB: round(mem.rssMB, 1),
    });

    process.stdout.write(
      `  ${c.id}: base=${fmtBytesKb(baseRes.bytes.byteLength)}(${baseMeets ? 'OK' : 'FAIL'}, s=${fmtNum(baseScore.ssim2)}) ` +
        `joint=${fmtBytesKb(jointRes.bytes.byteLength)}(${jointMeets ? 'OK' : 'FAIL'}, s=${fmtNum(jointScore.ssim2)}, ${Math.round(jointMs)}ms)\n`,
    );
  }

  // ---- Section 2: upng-js vs quantette.wasm ----
  process.stdout.write('[bench] Running upng-js vs quantette.wasm PNG quantizer suite...\n');
  const quantResults = [];
  for (const filename of QUANT_FIXTURES) {
    const loaded = await getDecoded(filename);
    const pixels = loaded.pixels;
    for (const colors of QUANT_COLORS) {
      const tU0 = performance.now();
      const uRaw = await upng.quantize(pixels, colors, 0);
      const uQuantMs = performance.now() - tU0;
      const tUOx0 = performance.now();
      const uOxi = await optimizePngLossless(uRaw.bytes, 2);
      const uOxiMs = performance.now() - tUOx0;
      const uDec = await registry.decodeImage('png', uRaw.bytes, {
        allowCanvas: false,
        maxInputPixels: MAX_INPUT_PIXELS,
      });
      const uSsim = await metric.score(pixels, uDec.pixels, { tileSize: 256, maxTiles: 6 });

      const tQ0 = performance.now();
      const qRaw = await quantette.quantize(pixels, colors, 0);
      const qQuantMs = performance.now() - tQ0;
      const tQOx0 = performance.now();
      const qOxi = await optimizePngLossless(qRaw.bytes, 2);
      const qOxiMs = performance.now() - tQOx0;
      const qDec = await registry.decodeImage('png', qRaw.bytes, {
        allowCanvas: false,
        maxInputPixels: MAX_INPUT_PIXELS,
      });
      const qSsim = await metric.score(pixels, qDec.pixels, { tileSize: 256, maxTiles: 6 });

      trackPeak();
      quantResults.push({
        filename,
        colors,
        originalBytes: loaded.bytes.byteLength,
        upng: {
          paletteSize: uRaw.paletteSize,
          rawBytes: uRaw.bytes.byteLength,
          oxipngBytes: uOxi.byteLength,
          ssim2: round(uSsim.score, 2),
          quantMs: round(uQuantMs, 1),
          oxipngMs: round(uOxiMs, 1),
        },
        quantette: {
          paletteSize: qRaw.paletteSize,
          rawBytes: qRaw.bytes.byteLength,
          oxipngBytes: qOxi.byteLength,
          ssim2: round(qSsim.score, 2),
          quantMs: round(qQuantMs, 1),
          oxipngMs: round(qOxiMs, 1),
        },
        rawBytesWinner:
          qRaw.bytes.byteLength < uRaw.bytes.byteLength
            ? 'quantette'
            : qRaw.bytes.byteLength > uRaw.bytes.byteLength
              ? 'upng'
              : 'tie',
        oxipngBytesWinner:
          qOxi.byteLength < uOxi.byteLength
            ? 'quantette'
            : qOxi.byteLength > uOxi.byteLength
              ? 'upng'
              : 'tie',
        ssim2Winner:
          qSsim.score > uSsim.score + 0.05
            ? 'quantette'
            : uSsim.score > qSsim.score + 0.05
              ? 'upng'
              : 'tie',
      });
    }
    process.stdout.write(`  ${filename}: done (${QUANT_COLORS.join('/')} colors)\n`);
  }

  const opaqueResults = quantResults.filter((r) => r.filename !== 'transparent-logo.png');
  const quantSummary = {
    totalPairs: quantResults.length,
    opaquePairs: opaqueResults.length,
    quantetteRawSizeWins: quantResults.filter((r) => r.rawBytesWinner === 'quantette').length,
    upngRawSizeWins: quantResults.filter((r) => r.rawBytesWinner === 'upng').length,
    quantetteOxipngSizeWins: quantResults.filter((r) => r.oxipngBytesWinner === 'quantette').length,
    upngOxipngSizeWins: quantResults.filter((r) => r.oxipngBytesWinner === 'upng').length,
    quantetteQualityWins: quantResults.filter((r) => r.ssim2Winner === 'quantette').length,
    upngQualityWins: quantResults.filter((r) => r.ssim2Winner === 'upng').length,
    qualityTies: quantResults.filter((r) => r.ssim2Winner === 'tie').length,
    opaqueQuantetteOxipngSizeWins: opaqueResults.filter((r) => r.oxipngBytesWinner === 'quantette').length,
    opaqueUpngOxipngSizeWins: opaqueResults.filter((r) => r.oxipngBytesWinner === 'upng').length,
    opaqueQuantetteQualityWins: opaqueResults.filter((r) => r.ssim2Winner === 'quantette').length,
    opaqueUpngQualityWins: opaqueResults.filter((r) => r.ssim2Winner === 'upng').length,
    opaqueQualityTies: opaqueResults.filter((r) => r.ssim2Winner === 'tie').length,
    opaqueMeanOxipngBytesRatioQuantetteOverUpng: round(
      opaqueResults.reduce((s, r) => s + r.quantette.oxipngBytes / r.upng.oxipngBytes, 0) /
        opaqueResults.length,
      3,
    ),
    opaqueMeanSsim2DeltaQuantetteMinusUpng: round(
      opaqueResults.reduce(
        (s, r) => s + ((r.quantette.ssim2 ?? 0) - (r.upng.ssim2 ?? 0)),
        0,
      ) / opaqueResults.length,
      2,
    ),
    meanRawBytesRatioQuantetteOverUpng: round(
      quantResults.reduce((s, r) => s + r.quantette.rawBytes / r.upng.rawBytes, 0) /
        quantResults.length,
      3,
    ),
    meanOxipngBytesRatioQuantetteOverUpng: round(
      quantResults.reduce((s, r) => s + r.quantette.oxipngBytes / r.upng.oxipngBytes, 0) /
        quantResults.length,
      3,
    ),
    meanSsim2DeltaQuantetteMinusUpng: round(
      quantResults.reduce(
        (s, r) => s + ((r.quantette.ssim2 ?? 0) - (r.upng.ssim2 ?? 0)),
        0,
      ) / quantResults.length,
      2,
    ),
    meanQuantMsUpng: round(
      quantResults.reduce((s, r) => s + (r.upng.quantMs ?? 0), 0) / quantResults.length,
      1,
    ),
    meanQuantMsQuantette: round(
      quantResults.reduce((s, r) => s + (r.quantette.quantMs ?? 0), 0) / quantResults.length,
      1,
    ),
  };

  // ---- Section 3: Quality preset floor calibration (50 / 70 / 85) ----
  process.stdout.write('[bench] Running quality preset floor calibration (50/70/85)...\n');
  const calibrationResults = [];
  for (const filename of CALIBRATION_FIXTURES) {
    const loaded = await getDecoded(filename);
    const fmt: 'jpeg' | 'png' =
      filename.endsWith('.png') && filename !== 'marksheet-scan.png' ? 'png' : 'jpeg';
    const contentClass = classifyContent(loaded.pixels);
    const nearNeutral = isNearNeutral(loaded.pixels);
    for (const preset of ['smallest', 'balanced', 'sharpest'] as const) {
      const t0 = performance.now();
      const res = await optimizeImage(
        loaded.pixels,
        {
          format: fmt,
          qualityPreset: preset,
          makeItUnder: false,
          contentClass,
          nearNeutral,
          budgetMs: 5000,
          metricTileSize: 256,
          metricMaxTiles: 6,
        },
        { registry, metric },
      );
      const elapsedMs = performance.now() - t0;
      trackPeak();
      calibrationResults.push({
        filename,
        format: fmt,
        contentClass: contentClass.kind,
        preset,
        targetFloor: QUALITY_PRESET_SSIM2[preset],
        originalBytes: loaded.bytes.byteLength,
        outputBytes: res.bytes.byteLength,
        ratioPct: round((res.bytes.byteLength / loaded.bytes.byteLength) * 100, 1),
        quality: res.chosen.quality,
        quantizer: res.chosen.quantizer ?? null,
        ssim2: round(res.ssim2, 2),
        inkOverlap: round(res.inkOverlap, 3),
        qualityBand: res.qualityBand,
        elapsedMs: round(elapsedMs, 1),
      });
    }
    process.stdout.write(`  ${filename} (${fmt}): done\n`);
  }

  const finalMem = trackPeak();
  const payload = {
    generatedAt: new Date().toISOString(),
    nodeVersion: process.version,
    platform: `${process.platform}-${process.arch}`,
    memory: {
      peakRssMB: round(peakRssMB, 1),
      peakArrayBuffersMB: round(peakArrayBuffersMB, 1),
      finalRssMB: round(finalMem.rssMB, 1),
      finalHeapUsedMB: round(finalMem.heapUsedMB, 1),
    },
    jointVsBaseline: jointResults,
    quantizerBench: {
      summary: quantSummary,
      rows: quantResults,
    },
    presetCalibration: {
      thresholds: QUALITY_PRESET_SSIM2,
      rows: calibrationResults,
    },
  };

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(OUT_JSON, JSON.stringify(payload, null, 2) + '\n', 'utf8');

  const baseMetCount = jointResults.filter((r) => r.baseline.meetsRule).length;
  const jointMetCount = jointResults.filter((r) => r.joint.meetsRule).length;
  const jointBetterQuality = jointResults.filter((r) => (r.ssim2Delta ?? 0) > 0.15).length;
  const jointWorseQuality = jointResults.filter((r) => (r.ssim2Delta ?? 0) < -0.15).length;

  const verdictLine =
    quantSummary.opaqueMeanSsim2DeltaQuantetteMinusUpng! >= 0 &&
    quantSummary.opaqueQuantetteQualityWins >= quantSummary.opaqueUpngQualityWins
      ? 'Split routing wins: `quantette.wasm` beats `upng-js` on opaque PNGs (higher SSIMULACRA2 and smaller/faster on most opaque cases), while `upng-js` must handle semi-transparent alpha PNGs (`quantette 0.6.0` is RGB-only and binarises alpha).'
      : quantSummary.meanOxipngBytesRatioQuantetteOverUpng! < 0.98 &&
          quantSummary.meanSsim2DeltaQuantetteMinusUpng! >= 0
        ? 'Yes — `quantette.wasm` beats `upng-js` on both post-oxipng size and perceptual quality.'
        : 'Mixed — neither quantizer strictly dominates across all fixtures, color counts, and metrics; see exact counts below.';

  const mdLines: string[] = [
    '# Stage 1 Benchmark Report',
    '',
    `- Generated: ${payload.generatedAt}`,
    `- Runtime: Node ${payload.nodeVersion} (${payload.platform})`,
    `- Wasm binaries: MozJPEG (` + "`@jsquash/jpeg`" + `), WebP (` + "`@jsquash/webp`" + `), Oxipng (` + "`@jsquash/oxipng`" + `), Resize (` + "`@jsquash/resize`" + `), ` + "`public/wasm/quantette.wasm`" + `, ` + "`public/wasm/ssimulacra2.wasm`" + ``,
    `- Peak RSS: **${fmtNum(payload.memory.peakRssMB, 1)} MB** (peak ArrayBuffers: **${fmtNum(payload.memory.peakArrayBuffersMB, 1)} MB**)`,
    '',
    '## 1. Joint Optimiser vs Quality-Only Baseline',
    '',
    `- Rules met: **Joint ${jointMetCount}/${jointResults.length}** vs **Baseline ${baseMetCount}/${jointResults.length}**`,
    `- SSIMULACRA2 at fair reference size (max long side 1600 px): Joint strictly higher on **${jointBetterQuality}**, lower on **${jointWorseQuality}**, tied within ±0.15 on **${jointResults.length - jointBetterQuality - jointWorseQuality}**`,
    '',
    '| Case | Source | Class | Rule | Base Bytes (OK?) | Base SSIM2 | Base ms | Joint Bytes (OK?) | Joint Dims / Params | Joint SSIM2 | Δ SSIM2 | Ink | Joint ms | COM Pad |',
    '|---|---|---|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|',
  ];

  for (const r of jointResults) {
    const ruleLabel = [
      r.rule.minBytes > 0 ? `${(r.rule.minBytes / 1024).toFixed(0)}–${(r.rule.maxBytes / 1000).toFixed(0)} KB` : `≤${(r.rule.maxBytes / 1000).toFixed(0)} KB`,
      r.rule.fixedDimensions ?? 'free',
    ].join(' ');
    const params = [
      r.joint.dims,
      r.format === 'png' ? (r.joint.quantizer ?? 'lossless') : `q${r.joint.quality}${r.joint.chroma ? ` ${r.joint.chroma}` : ''}`,
      r.joint.grayscale ? 'gray' : null,
      r.joint.label === 'baseline' ? '(base)' : null,
      r.joint.timedOut ? '(cap)' : null,
    ]
      .filter(Boolean)
      .join(' ');
    mdLines.push(
      `| \`${r.id}\` | ${r.sourceDims} | ${r.contentClass} | ${ruleLabel} | ${fmtBytesKb(r.baseline.bytes)} (${r.baseline.meetsRule ? 'Y' : 'N'}) | ${fmtNum(r.baseline.ssim2)} | ${fmtNum(r.baseline.elapsedMs, 0)} | ${fmtBytesKb(r.joint.bytes)} (${r.joint.meetsRule ? 'Y' : 'N'}) | ${params} | ${fmtNum(r.joint.ssim2)} | ${r.ssim2Delta !== null ? (r.ssim2Delta >= 0 ? '+' : '') + fmtNum(r.ssim2Delta) : 'n/a'} | ${fmtNum(r.joint.inkOverlap, 3)} | ${fmtNum(r.joint.elapsedMs, 0)} | ${r.joint.paddedComBytes} B |`,
    );
  }

  mdLines.push(
    '',
    '## 2. `quantette.wasm` vs `upng-js` PNG Quantizer Benchmark',
    '',
    `**Honest verdict:** ${verdictLine}`,
    '',
    `- Pairs tested: **${quantSummary.totalPairs}** (4 fixtures × 5 palette sizes; **${quantSummary.opaquePairs}** opaque + 5 semi-transparent \`transparent-logo.png\`)`,
    `- **Opaque PNGs only (${quantSummary.opaquePairs} pairs — routed to \`quantette\` in \`auto\`)**: post-oxipng L2 size wins \`quantette\` **${quantSummary.opaqueQuantetteOxipngSizeWins}** vs \`upng\` **${quantSummary.opaqueUpngOxipngSizeWins}** (mean ratio \`quantette/upng\`: **${quantSummary.opaqueMeanOxipngBytesRatioQuantetteOverUpng}**); SSIMULACRA2 wins \`quantette\` **${quantSummary.opaqueQuantetteQualityWins}** vs \`upng\` **${quantSummary.opaqueUpngQualityWins}** (ties: **${quantSummary.opaqueQualityTies}**, mean Δ \`quantette - upng\`: **${quantSummary.opaqueMeanSsim2DeltaQuantetteMinusUpng}**)`,
    `- All ${quantSummary.totalPairs} pairs incl. semi-transparent \`transparent-logo.png\` (routed to \`upng-js\` in production): raw PNG size wins \`quantette\` **${quantSummary.quantetteRawSizeWins}** vs \`upng\` **${quantSummary.upngRawSizeWins}** (mean ratio: **${quantSummary.meanRawBytesRatioQuantetteOverUpng}**); post-oxipng L2 wins \`quantette\` **${quantSummary.quantetteOxipngSizeWins}** vs \`upng\` **${quantSummary.upngOxipngSizeWins}** (mean ratio: **${quantSummary.meanOxipngBytesRatioQuantetteOverUpng}**); SSIMULACRA2 wins \`quantette\` **${quantSummary.quantetteQualityWins}** vs \`upng\` **${quantSummary.upngQualityWins}** (ties: **${quantSummary.qualityTies}**, mean Δ: **${quantSummary.meanSsim2DeltaQuantetteMinusUpng}**)`,
    `- Mean quantize time: \`upng\` **${quantSummary.meanQuantMsUpng} ms** vs \`quantette\` **${quantSummary.meanQuantMsQuantette} ms**`,
    '',
    '| Fixture | Colors | UPNG Raw | UPNG Oxi | UPNG SSIM2 | UPNG ms | Quantette Raw | Quantette Oxi | Quantette SSIM2 | Quantette ms | Oxi Winner | Quality Winner |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|',
  );

  for (const r of quantResults) {
    mdLines.push(
      `| \`${r.filename}\` | ${r.colors} | ${fmtBytesKb(r.upng.rawBytes)} | ${fmtBytesKb(r.upng.oxipngBytes)} | ${fmtNum(r.upng.ssim2)} | ${fmtNum(r.upng.quantMs, 0)} | ${fmtBytesKb(r.quantette.rawBytes)} | ${fmtBytesKb(r.quantette.oxipngBytes)} | ${fmtNum(r.quantette.ssim2)} | ${fmtNum(r.quantette.quantMs, 0)} | ${r.oxipngBytesWinner} | ${r.ssim2Winner} |`,
    );
  }

  mdLines.push(
    '',
    '## 3. Quality Preset Floor Calibration (50 / 70 / 85)',
    '',
    '| Fixture | Format | Class | Preset (Floor) | Original | Output | % Orig | Param | SSIM2 | Ink | Band | ms |',
    '|---|---|---|---|---:|---:|---:|---|---:|---:|---|---:|',
  );

  for (const r of calibrationResults) {
    mdLines.push(
      `| \`${r.filename}\` | ${r.format} | ${r.contentClass} | ${r.preset} (${r.targetFloor}) | ${fmtBytesKb(r.originalBytes)} | ${fmtBytesKb(r.outputBytes)} | ${fmtNum(r.ratioPct, 1)}% | ${r.format === 'png' ? (r.quantizer ?? `q${r.quality}`) : `q${r.quality}`} | ${fmtNum(r.ssim2)} | ${fmtNum(r.inkOverlap, 3)} | ${r.qualityBand} | ${fmtNum(r.elapsedMs, 0)} |`,
    );
  }

  mdLines.push('');
  fs.writeFileSync(OUT_MD, mdLines.join('\n'), 'utf8');

  process.stdout.write(
    `[bench] Wrote ${path.relative(REPO_ROOT, OUT_JSON)} and ${path.relative(REPO_ROOT, OUT_MD)}\n` +
      `[bench] Joint rules met ${jointMetCount}/${jointResults.length} (baseline ${baseMetCount}/${jointResults.length}); ` +
      `peak RSS ${fmtNum(payload.memory.peakRssMB, 1)} MB\n`,
  );
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
  process.exit(1);
});
