# compressit

Free, client-side image and PDF compressor for strict upload rules (size limits, pixel dimensions, formats, and DPI). Runs entirely in the browser with zero backend, no accounts, no ads, no analytics, and no cookies.

## Status and Stage Scope

- **Stage 1 (complete):** Image workflows on `/image` — JPG/PNG/WebP/HEIC input (magic-byte detection), deterministic upload-rule parser, file checker, quality presets (`50` / `70` / `85` SSIMULACRA2 floors), joint size/quality/dimension optimiser, signature cleanup (Sauvola thresholding; thumb impressions hard-blocked from binarisation), draggable/keyboard photo crop, resize (px or cm + DPI), lossless metadata stripping, ICC/P3 handling, before/after slider + zoom modal, batch processing, and store-mode ZIP export.
- **Stage 2 (complete):** PDF compression on `/pdf` — client-side inspection and compression using five replaceable `PdfEngine`s (lossless cleanup, surgical image replacement, lazy-loaded Ghostscript `10.06.0`, lossless-mask MRC scan compression, and explicit opt-in page rasterisation), safety guards for signed PDFs / forms / attachments / password-protected files / damaged xrefs, page comparison modal, and Devanagari-safe verification.
- **Stage 3 (complete):** PWA/offline install, Android Web Share Target, English/Hindi UI (`/hi/*`), 12 prerendered static SEO routes, in-app browser notice, `beforeunload` leave warning, and Screen Wake Lock while processing.
- **Stage 4 (partial core + benchmarks; UI not wired yet):** Implemented and unit-tested core modules for images-to-PDF (`src/pdf/imagesToPdf.ts`), size-limited PDF splitting + ZIP export (`src/pdf/splitPdf.ts`), and perspective/homography correction (`src/optimize/perspective.ts`), plus read-only feasibility benchmarks for `jpegli` vs MozJPEG and WebGPU SSIMULACRA2. No Stage 4 UI routes or encoder wiring have been added yet.

## Quick Start

```sh
npm install
npm run pdf:assets   # Copy self-hosted Ghostscript & pdf.js assets into public/ (idempotent)
npm run dev          # Runs pdf:assets, then starts Vite dev server
npm run typecheck    # tsc -b --noEmit
npm run build        # Runs pdf:assets, Vite build to dist/, and scripts/prerender.mjs (12 routes)
npm test             # Vitest unit and integration suites
npm run test:e2e     # Playwright E2E suite against dist/ (with public/_headers)
npm run corpus       # Regenerate synthetic image test corpus (requires python3/media tools)
npm run bench        # Re-run Stage 1 wasm benchmarks -> docs/benchmarks/stage1-benchmark.{md,json}
```

### Stage 2 PDF Runtime Assets (`npm run pdf:assets`)

`scripts/copy-pdf-assets.mjs` runs automatically before `npm run dev` and `npm run build` (and is idempotent and size-checked). It copies self-hosted runtime assets from `node_modules/` into gitignored directories under `public/`:

- `public/wasm/gs/`: 2 files, `15,571,079 B` (`gs.js` `38,034 B`, `gs.wasm` `15,533,045 B` from `@okathira/ghostpdl-wasm/dist/`)
- `public/pdfjs/cmaps/`: 169 files, `1,167,747 B`
- `public/pdfjs/standard_fonts/`: 16 files, `798,046 B`
- `public/pdfjs/iccs/`: 2 files, `15,017 B`
- `public/pdfjs/wasm/`: 9 files, `440,048 B` (`jbig2.wasm` `103,671 B`, `openjpeg.wasm` `220,817 B`, `qcms_bg.wasm` `96,589 B`, plus 6 licence files)
- `quickjs-eval.*`, `*_nowasm_fallback.js`, `LICENSE_QUICKJS`, and `LICENSE_PDFJS_QUICKJS` are excluded and actively pruned.

`tests/fixtures/pdf/generated/` is also gitignored; committed corpus metadata lives in `tests/corpus/pdf-manifest.json` (`19` synthetic fixtures, zero PII).

### Rebuilding Local WebAssembly Modules

Prebuilt zero-import binaries already live in `public/wasm/ssimulacra2.wasm` (44,673 bytes) and `public/wasm/quantette.wasm` (78,114 bytes). To rebuild them from Rust source, see [wasm/README.md](./wasm/README.md).

### Deployment Headers (CSP)

Deploy `public/_headers` (copied into `dist/_headers`) as **HTTP response headers**, not `<meta http-equiv="Content-Security-Policy">` tags (`frame-ancestors` and worker CSP enforcement require real HTTP headers):

```text
/*
  Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self' blob:; img-src 'self' blob: data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
```

For local verification against `dist/` with these exact headers applied, `npm run test:e2e` serves `dist/` through `scripts/serve-dist.mjs`.

If you want the UI's source-code link to point to a specific repository URL, set `VITE_SOURCE_URL` at build time; no third-party repository URL is hardcoded. Set `SITE_URL` at build time to emit absolute canonical URLs, `hreflang` links, and `sitemap.xml` during prerendering.

## Architecture Highlights

### Stage 1 — Images (`/image`)

- **Codecs and resize:** WebAssembly codecs via `@jsquash/jpeg` (MozJPEG), `@jsquash/webp` (`libwebp`), `@jsquash/oxipng`, and `@jsquash/resize`, plus lazy pure-JS `jpeg-js` fallback for 4-channel CMYK/YCCK JPEGs (EXIF orientation applied once by the pipeline).
- **CSP-safe HEIC split:** HEIC decoding stays on the main thread (`src/codecs/heic-main.ts`), trying native `createImageBitmap` first and lazily falling back to the CSP-safe `heic-to/csp` entry point (`libheif` `1.23.7`, `type: 'bitmap'`). Default `heic-to` and `heic-to/next` are never imported.
- **Perceptual metric (`ssimulacra2.wasm`):** Standalone zero-import Rust build of `ssimulacra2 0.5.1` (`yuvxyb 0.4.2`). Vendors `v_frame 0.3.9` in `wasm/ssimulacra2-wasm/vendor/v_frame/` patched to remove an unused `#[wasm_bindgen]` attribute (see [PATCH.md](./wasm/ssimulacra2-wasm/vendor/v_frame/PATCH.md)).
- **PNG quantizer split routing (`quantette.wasm` vs `upng-js`):** `quantette.wasm` (`quantette 0.6.0`, OKLab Wu + MacQueen k-means, zero imports) handles opaque PNGs in `auto` mode. Because `quantette 0.6.0` is RGB-only and binarises alpha, `src/optimize/joint.ts` routes semi-transparent PNGs to `upng-js`.
- **KB ambiguity handling:** Upload rules using KB are bounded conservatively to `[minKB * 1024, maxKB * 1000]` bytes (aiming inside the upper bound), and displayed file sizes use `1 KB = 1024 bytes`.
- **Verified presets:** `src/data/presets.ts` includes four IBPS CRP PO/MT-XVI (2026) presets verified against `photo_upload_guide.pdf` (PDF metadata date `2026-06-30`, verified `2026-12-22`), plus three generic presets without fabricated source URLs or verification dates.
- **Packaging:** Batch ZIP downloads use `fflate` in store mode.

### Stage 2 — PDF (`/pdf`)

- **Five replaceable `PdfEngine`s:**
  1. `lossless-cleanup` (`src/pdf/engines/losslessCleanup.ts`): lossless stream/structural cleanup preserving text, forms, annotations, and attachments.
  2. `surgical-images` (`src/pdf/engines/surgicalImages.ts`, main engine): replaces only compressible 8-bit `DeviceGray`/`DeviceRGB` image XObjects (and paired `/SMask` groups via union-find) using the exact two-phase budget allocator in `src/pdf/allocator.ts` (optimal max-min binary search on quality threshold `T*` followed by greedy marginal `dScore / dBytes` upgrades, enforcing `inkOverlap >= 0.85` for text-like images when feasible). Enforces the `DeviceGray` JPEG invariant by checking JPEG `SOF` component count (`parseJpegSofComponents` must report `1` before declaring `/DeviceGray`).
  3. `ghostscript` (`src/pdf/engines/ghostscript.ts`, `src/pdf/gsLoader.ts`): wraps Ghostscript `10.06.0` (`@okathira/ghostpdl-wasm`). Uses PostScript `setdistillerparams` `/QFactor` because `-dJPEGQ` is ignored by `pdfwrite` in `10.06.0`. Fetches `gs.wasm` (`~15.5 MB` / `15,533,045 B`) lazily via streaming `fetch` with `\0asm` validation, caches it in Cache API (`compressit-gs-v1`), and instantiates a **fresh Emscripten `Module` per `callMain`** (unlinking MEMFS `/in.pdf` and `/out.pdf` in `finally`) to avoid the singleton multi-call OOB trap.
  4. `mrc-scan` (`src/pdf/engines/mrcScan.ts`, `src/pdf/ccitt-g4.ts`): pure-TypeScript lossless CCITT Group 4 (`CCITTFaxDecode` `/K -1`) vs packed 1-bit `FlateDecode` text mask (chooses the strictly smaller lossless encoding — never lossy JBIG2), preserving invisible `3 Tr` OCR text layers.
  5. `rasterize-smallest` (`src/pdf/engines/rasterizeSmallest.ts`): explicit opt-in only (`requiresExplicitOptIn: true`; hard guard returns `null` with zero renders unless `allowRasterizeSmallest === true`).
- **`pdf.js` runtime:** `src/pdf/pdfjsRuntime.ts` loads `pdfjs-dist` `6.5.438` in single-thread fake-worker mode and sets `disableFontFace: true` inside Web Workers where `document.fonts` is unavailable so `OffscreenCanvas` renders legible text instead of tofu boxes.
- **Worker lifecycle and size caps:** `src/hooks/usePdfProcessor.ts` spawns a fresh Web Worker (`src/worker/pdf.worker.ts`) per run and terminates it in `finally` (and immediately on Cancel). Input caps are `30 MB` on mobile and `150 MB` on desktop (`MAX_PDF_BYTES_MOBILE` / `MAX_PDF_BYTES_DESKTOP` in `src/pdf/constants.ts`). Target presets (`PDF_TARGET_PRESETS`) reuse decimal `kbToMaxBytes`.
- **Verification and Devanagari text guard:** `src/pdf/verify.ts` and `src/pdf/textDiff.ts` verify rendered pages (capped via `computeVerifyRenderBudget`), form/attachment survival, and **NFC-only** (never NFKD/NFKC) text diffing. This caught real Ghostscript `10.06.0` `pdfwrite` Devanagari conjunct mangling on `hindi-text.pdf` (`परीक्षण` → `परी्ቌण`, `devanagariRecall: 0.8754` vs the `0.995` floor), rejecting the candidate so the pipeline falls back safely to `lossless-cleanup`.

### Stage 3 — PWA, Share Target, i18n, SEO, and UX Guards

- **Service worker and offline caching:** Built with `vite-plugin-pwa@2.0.0` in `injectManifest` mode (`src/sw.ts`, `registerType: 'prompt'`, `injectRegister: false`). The app-shell precache has **16 entries (~1.19 MiB)** and excludes all `.wasm`, `gs.wasm`, `heic-to`, `pdf.worker`, and `pdfjs` assets (`compressit-gs-v1` remains the single owner of `gs.wasm`). Navigations use a network-first `NavigationRoute` with offline fallback to the precached shell; runtime caches use `CacheFirst` with `purgeOnQuotaError` and an evicted-cache fallback.
- **Install and update UX:** The install prompt is offered only after a successful compression/output, and pending service-worker updates are deferred while work is busy.
- **Android Web Share Target:** `POST /share-target` is intercepted in `src/sw.ts`, written to IndexedDB, redirected via HTTP `303`, consumed by the app, and deleted immediately after use.
- **English / Hindi localisation:** Language switcher routes between English and Hindi (`/hi/*`) with a dynamically loaded `hi` chunk, enforced by a recursive key and placeholder parity test. `InfoSections` is now route-aware for `/image` and `/pdf`.
- **Static SEO prerendering and icons:** `scripts/prerender.mjs` emits **12 prerendered static HTML routes** without a headless browser, including `hreflang="en|hi|x-default"`; setting `SITE_URL` enables absolute canonical URLs and `sitemap.xml`. App icons (`public/icons/*.png`) are generated from `favicon.svg`.
- **Browser and active-job guards:** In-app browser notice (`"Open in Chrome or Safari"`), `beforeunload` leave warning, and Screen Wake Lock active while compression is running.

### Stage 4 — Partial Core Modules (Not Yet Wired to UI)

- **Images to PDF (`src/pdf/imagesToPdf.ts`):** `buildPdfFromImages` packs multiple images into a target-sized PDF, reusing Stage 2 `allocateImageBudget()`, `computeAvailableImageBudget()`, and `compositeRgbaOverWhite` (`3/3` unit tests in `src/pdf/__tests__/imagesToPdf.test.ts`).
- **Size-limited PDF splitting (`src/pdf/splitPdf.ts`):** `splitPdfToLimit` partitions PDF pages to stay under a byte limit, and `zipSplitParts` bundles parts by reusing `buildStoreZip` (`3/3` unit tests in `src/pdf/__tests__/splitPdf.test.ts`).
- **Perspective correction (`src/optimize/perspective.ts`):** Zero-dependency Hartley-normalized 8×8 homography solver and bilinear inverse warp, designed to be canvas-noise safe (`7/7` unit tests in `src/optimize/__tests__/perspective.test.ts`).

## Benchmark Summary (Verified)

### Stage 1 — Images

Source: [docs/benchmarks/stage1-benchmark.md](./docs/benchmarks/stage1-benchmark.md) (generated `2026-12-22T12:10:31.820Z`, Node `v26.7.0`, `linux-x64`, real wasm codecs).

- **Memory:** Peak RSS **2615.7 MB**, peak ArrayBuffers **486.7 MB** (includes 48 MP fixture benchmarks in Node).
- **Joint optimiser vs quality-only baseline:**
  - Rules met: **Joint 16/16** vs **Baseline 10/16**.
  - SSIMULACRA2 at fair reference size (max long side `1600 px`): Joint strictly higher on **10**, lower on **0**, tied within ±0.15 on **6**.
  - Notable cases: `photo-12mp-20kb` (`18.3 KB` OK, `436×327 q86`, SSIM2 `58.0` vs baseline `75.0 KB` fail, `-27.7`); `photo-12mp-50kb` (`43.9 KB` OK, `1001×750 q75`, SSIM2 `71.3` vs baseline `75.0 KB` fail, `-27.7`); `photo-48mp-100kb` (`87.7 KB` OK, `1415×1061 q84`, SSIM2 `82.6` vs baseline `289.0 KB` fail, `-24.1`); `photo-48mp-200kb` (`181.5 KB` OK, `1600×1200 q93`, SSIM2 `90.5` vs baseline `289.0 KB` fail, `-24.1`); `small-clean-sig-10-20kb-140x60` and `signature-shadowed-10-20kb-140x60` (both `10.0 KB` OK via JPEG COM padding of `6657 B` / `3669 B`, SSIM2 `96.6` / `95.8` vs baseline `3.1 KB` / `5.8 KB` fails).
- **`quantette.wasm` vs `upng-js` (20 pairs: 15 opaque + 5 semi-transparent):**
  - **15 opaque pairs (routed to `quantette.wasm` in `auto`):** post-oxipng L2 size wins `quantette` **11** vs `upng-js` **4** (mean ratio `0.979`); SSIMULACRA2 wins `quantette` **14** vs `upng-js` **0** (1 tie, mean Δ `+0.90`).
  - **5 semi-transparent pairs (`transparent-logo.png`, routed to `upng-js` in `auto`):** `upng-js` wins SSIMULACRA2 **5–0** (`65.5`–`95.2` vs `-27.7` to `-27.6`).
  - Mean quantize time across all 20 pairs: `quantette.wasm` **110.3 ms** vs `upng-js` **156.4 ms**.
- **Quality preset floors (`50` / `70` / `85`):**
  - Photos & scanned document (`photo-gps-meta.jpg`, `photo-12mp.jpg`, `marksheet-scan.png`): `51.4`–`58.7` (smallest) / `70.1`–`71.8` (balanced) / `85.2`–`87.1` (sharpest).
  - Graphics/UI/signature/thumb: `screenshot-ui.png` (`68.7` / `87.2` / `87.2`), `flat-graphic.png` (`85.9` across all three), `signature-shadowed.jpg` (`83.9` / `82.8` / `86.3`), `thumb-impression.jpg` (`57.9` / `71.4` / `86.2`).

### Stage 2 — PDF (Real WASM, `tests/integration/pdf-corpus.test.ts`)

| Fixture | Target | Orig B | Out B | % | Engine | Outcome | Worst SSIM2 | Post-fix ms | Pre-fix ms | Speedup | Verify |
| --- | --- | ---: | ---: | ---: | --- | --- | ---: | ---: | ---: | ---: | --- |
| `photo-heavy.pdf` | 500 KB | 1,696,814 | 476,489 | 28.1% | `surgical-images` | `met-target` | 74.25 | 8,648 | 67,374 | **7.8×** | pass |
| `photo-heavy.pdf` | 200 KB | 1,696,814 | 186,390 | 11.0% | `surgical-images` | `met-target` | 70.34 | 8,799 | 66,822 | **7.6×** | pass |
| `smask-image.pdf` | 200 KB | 775,302 | 54,028 | 7.0% | `surgical-images` | `met-target` | 95.25 | 2,223 | 4,039 | **1.8×** | pass |
| `long-scan.pdf` | 500 KB | 2,617,062 | 940,798 | 35.9% | `surgical-images` | `over-target` | 53.73 | 42,338 | 139,999 | **3.3×** | pass |
| `ocr-scan.pdf` | 100 KB | 386,141 | 91,877 | 23.8% | `surgical-images` | `met-target` | 52.69 | 5,958 | 21,911 | **3.7×** | pass |
| `digital-vector.pdf` | 25 KB | 53,621 | 52,991 | 98.8% | `lossless-cleanup` | `over-target` | 100.00 | 2,534 | 1,819 | — | pass |
| `gray-flate.pdf` | 30 KB | 68,106 | 12,811 | 18.8% | `surgical-images` | `met-target` | 93.52 | 1,635 | 4,258 | **2.6×** | pass |

- **Ghostscript multi-call stress test (`src/pdf/__tests__/ghostscript.test.ts`):** **26/26** consecutive real Ghostscript `10.06.0` `pdfwrite` runs passed (`3,035 ms` in the full Vitest run; 26 distinct Emscripten instances, 0 OOB traps, MEMFS unlinked after every call).

### Stage 4 — Feasibility Checks (Not Wired Into the App)

Read-only checks conducted outside the app workspace (no Stage 4 codec or GPU dependency has been added to `package.json` or the app):

- **`jpegli` vs MozJPEG (`@winrisef/jpegli-wasm@0.1.1`, published `2026-12-01`):** MIT wrapper + BSD-3 `jpegli` (plus Highway Apache-2/BSD, libjpeg-turbo BSD/zlib/IJG, Emscripten MIT/NCSA). `jpegli.wasm` is `148 KB` raw (`59.0 KB` gz) vs `mozjpeg_enc.wasm` `246 KB` raw (`59.9 KB` gz), with `0` `eval` / `new Function` / `importScripts` and `0` runtime dependencies. Encode-only (MozJPEG decode/EXIF remains required). Benchmarked in `/tmp/jpegli-bench` on `photo-12mp.jpg` (`4000×3000`, 9-tile `256×256` SSIMULACRA2 via `public/wasm/ssimulacra2.wasm`):

  | Mode (4:2:0) | MozJPEG | `jpegli` | Comparison |
  | --- | --- | --- | --- |
  | Baseline Q70 vs `d=3.0` | `601.5 KB \| 66.66 \| 565 ms` | `619.0 KB \| 69.97 \| 127 ms` | `+3.3` SSIM2, `4.4×` faster |
  | Baseline Q85 vs `d=1.5` | `1355.5 KB \| 82.19 \| 809 ms` | `1292.9 KB \| 82.02 \| 141 ms` | `-4.6%` size, `5.7×` faster |
  | Baseline Q92 vs `d=1.0` | `1887.5 KB \| 89.30 \| 954 ms` | `1782.5 KB \| 89.37 \| 142 ms` | `-5.6%` size, `6.7×` faster |
  | Progressive Q70 vs `d=3.0` | `553.7 KB \| 66.81 \| 1057 ms` | `557.8 KB \| 69.97 \| 199 ms` | `5.3×` faster |
  | Progressive Q85 vs `d=1.5` | `1327.2 KB \| 82.56 \| 1532 ms` | `1248.0 KB \| 82.02 \| 238 ms` | `-6.0%` size, `6.4×` faster |
  | Progressive Q92 vs `d=1.0` | `1952.9 KB \| 89.73 \| 2256 ms` | `1624.0 KB \| 89.37 \| 262 ms` | `-16.8%` size, `8.6×` faster |

  - **Caveats before shipping:** `0.1.1` single-maintainer package; exposes Butteraugli `distance` (`0–25`) rather than Q0–100; no `grayscale` flag in the wrapper; `index.js` omits `wasmBinary` arg (Node needed `dist/jpegli.js` directly). Needs `distance`↔`Q` calibration and browser tests before adoption.

- **WebGPU SSIMULACRA2 scoring:** No maintained WGSL/WebGPU `ssimulacra2` crate or npm package exists (`<= 2026-12-08`). Keeping the `44.6 KB` (`44,673 B`) zero-import `public/wasm/ssimulacra2.wasm` (already ~5–8 s on `photo-heavy.pdf` proxy scoring).

## Latest Verification

- `tsc -b --noEmit`: exit `0` (verified after Stage 4 core module additions)
- `npm run build`: exit `0` (`12` prerendered routes, `16`-entry SW precache; from Stage 3 — UI unchanged in Stage 4)
- Stage 3 full `npm run test` (`npx vitest run`): `35/36` test files, `264/265` tests passed
  - Only failure is the known Stage 2 `rasterize-smallest` quality-gate failure: direct opt-in on `photo-heavy.pdf` @ `150 KB` produced `136,875 B` at `150 DPI q18`, rejected by strict `DEFAULT_MIN_SSIM2 = 30` in `src/pdf/verify.ts` with `worstPageScore: 29.66` (`['pdf-verify-low-score']`)
- Stage 4 targeted Vitest runs (full combined suite not yet re-run):
  - `src/optimize/__tests__/perspective.test.ts`: `7/7` passed
  - `src/pdf/__tests__/imagesToPdf.test.ts` + `src/pdf/__tests__/splitPdf.test.ts`: `6/6` passed (`3/3` each)
- `npx playwright test`: **`46 passed, 4 skipped, 0 failed`** (from Stage 3 — UI unchanged in Stage 4; Chromium desktop `1280×800` and emulated mobile `360×780`, serving `public/_headers` verbatim)
  - `stage1`: `16/16` passed
  - `pdf`: `20/20` passed, `2` skipped (desktop-only GS cache & cancel checks skipped on mobile)
  - `stage3`: `10/10` passed, `2` skipped — includes `4/4` unique `<meta name="description">` even when SW-controlled
  - Zero CSP, console, page, external-network, or unexpected request-body errors

## Known Limits and What Was NOT Tested

### Stage 1 & Shared

- **No real mobile hardware tested yet:** Mobile testing used emulated `360×780` Chromium only — no real iPhone or Android device has been tested (including real OOM stress for the `30 MB` mobile / `150 MB` desktop PDF caps).
- **No Safari, Brave, or Firefox runs yet:** Browser E2E tests ran on Chromium only across Stages 1–3.
- **No real decodable `.heic` fixture locally:** No `libheif`/`heif-enc` encoder was available to generate a real HEIC image. `tests/fixtures/generated/fake-heic-renamed.jpg` is a header-only `ftyp(heic/mif1)` buffer used for magic-byte mismatch testing; `heic-to/csp` import isolation, mocked fallback handling, and lazy chunk compilation were verified, but it was not decoded end-to-end against a real camera HEIC file.
- **HEIC privacy-noise behavior:** On browsers that inject `<canvas>` privacy noise, `heic-to/csp` bitmap readback fails closed rather than silently emitting corrupted pixel data.
- **`quantette.wasm` pure-gray bin cap:** Strictly neutral images (`R == G == B`) occupy at most `64` diagonal bins in `BinnerU8x3<64, 64, 64>`, so `max_colors` values in `65..=255` cap at `64` colours (`max_colors === 256` hits the lossless fast-path and preserves all 256 shades).
- **48 MP memory footprint:** Peak RSS reached `2615.7 MB` (peak ArrayBuffers `486.7 MB`) during the Node benchmark sweep covering 48 MP images.
- **Minor visual polish notes from Stage 1 E2E screenshots:** On `360×780` full-page captures, the sticky batch bar overlaps the top of a batch card; in the desktop compare modal at `4×` zoom, the slider sits below the scrollable dialog fold; a very long Devanagari filename wraps its final `g` onto a second line in mobile check-only view.

### Stage 2 (PDF)

- **`MrcScanEngine` rejected on shadowed scans by pixel-wise verification:** Direct probe on `ocr-scan.pdf` produced `72,013 B` (`mrcPages: 2`, preserving `OCR-TEST-2026` + invisible `3 Tr` text on both pages), but `verifyPdfCandidate` rejected it with `worstPageScore: -64.21` (`['pdf-verify-low-score']`) because background shadow-flattening shifts luminance relative to the shadowed original. In the default pipeline, `surgical-images` met the `100 KB` target (`91,877 B`, `5,958 ms`, `OCR-TEST-2026` + `3 Tr` preserved).
- **`rasterize-smallest` borderline SSIM2 floor:** Direct opt-in run on `photo-heavy.pdf` @ `150 KB` chose `150 DPI q18` (`136,875 B`), hitting `worstPageScore: 29.66` vs `DEFAULT_MIN_SSIM2 = 30` in `src/pdf/verify.ts` (the 1 failing test in `npx vitest run`).
- **Ghostscript `10.06.0` Devanagari conjunct mangling:** `pdfwrite` mangles Devanagari conjuncts on `hindi-text.pdf` (`परीक्षण` → `परी्ቌण`, `devanagariRecall: 0.8754`). `textDiff.ts` + `verifyPdfCandidate` catch and reject it, falling back to `lossless-cleanup` / `surgical-images`.
- **Cairo-generated `hindi-text.pdf` `ToUnicode` entries:** `rsvg-convert`/`pango-view` emits `/Span << /ActualText ... >> BDC` with `31` `\uFFFD` entries in `ToUnicode`; `pdfjs-dist` `getTextContent()` does not substitute `ActualText`, so `textDiff.ts` checks *newly introduced* `\uFFFD` rather than pre-existing entries.

### Stage 3 (PWA, Share Target, UX Guards)

- **Real Android OS share-sheet launch:** `POST /share-target` interception and IndexedDB handoff were tested in Chromium Playwright, not from an actual Android share sheet.
- **Real `beforeinstallprompt` install UX:** Native browser install-banner flow and installed standalone launch were not verified on real devices.
- **Real WhatsApp / Instagram in-app webviews:** Detection logic and `"Open in Chrome or Safari"` banner were tested synthetically, not inside real WhatsApp or Instagram app webviews.
- **Real device Screen Wake Lock:** Wake Lock acquisition/release was not verified on physical mobile hardware (screen timeout behavior varies across OS/browsers).
- **Real iPhone / Android hardware and Safari / Brave / Firefox:** Still untested end-to-end (listed above under shared limits).

### Stage 4 (Partial Core & Feasibility)

- **No Stage 4 UI wiring yet:** `buildPdfFromImages`, `splitPdfToLimit` / `zipSplitParts`, and `perspective.ts` are unit-tested core modules only; they are not exposed in `/image`, `/pdf`, or E2E tests yet.
- **`@winrisef/jpegli-wasm@0.1.1` not integrated:** Benchmarked read-only in `/tmp/jpegli-bench` only. Single-maintainer `0.1.1` package; uses Butteraugli `distance` (`0–25`), lacks a `grayscale` flag in the wrapper, and requires `distance`↔`Q` calibration plus browser tests before wiring in.
- **No WebGPU SSIMULACRA2 port:** No maintained WGSL/WebGPU implementation exists (`<= 2026-12-08`); continuing with `public/wasm/ssimulacra2.wasm`.

## Licences

- `compressit` itself is licensed under **`AGPL-3.0-only`** — see [LICENSE](./LICENSE).
- Complete dependency and crate attributions (with verified versions, transitive dependencies, copied runtime asset licences, and Ghostscript source links) live in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md), including:
  - `@cantoo/pdf-lib` `2.11.1` — `MIT`
  - `pdfjs-dist` `6.5.438` — `Apache-2.0`
  - `@okathira/ghostpdl-wasm` `1.1.0` (Ghostscript `10.06.0`) — `AGPL-3.0-or-later`
  - `heic-to` `1.6.7` / bundled `libheif` `1.23.7` — `LGPL-3.0` (compatible with `AGPL-3.0-only`)
  - `jpeg-js` `0.4.4` — `BSD-3-Clause`
  - `ssimulacra2` `0.5.1` and vendored/patched `v_frame` `0.3.9` — `BSD-2-Clause`
  - `yuvxyb` `0.4.2` — `MIT`
  - `quantette` `0.6.0` — `MIT OR Apache-2.0`
  - `@jsquash/*` — `Apache-2.0`
  - `upng-js` `2.1.0` — `MIT` (`pako` `1.0.11` — `MIT AND Zlib`)
  - `fflate` `0.8.4` — `MIT`
  - `@fontsource-variable/anek-latin` & `anek-devanagari` `5.3.1` — `OFL-1.1`
  - `vite-plugin-pwa` `2.0.0` & `workbox-*` `7.4.1` — `MIT` (see [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md))
