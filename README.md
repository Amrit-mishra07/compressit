<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./public/brand/compressit-logo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./public/brand/compressit-logo-light.svg" />
    <img src="./public/brand/compressit-logo-light.svg" alt="compressit" height="48" />
  </picture>
</p>

<p align="center">
  <strong>Get your file under the limit.</strong><br />
  On-device image and PDF compressor for strict upload portals (size bands, exact pixels, format, DPI).<br />
  No upload endpoint, accounts, ads, analytics, AI calls, or cookie-setting code.<br />
  <a href="https://compressit.amritanshu8415.workers.dev"><strong>compressit.amritanshu8415.workers.dev</strong></a>
</p>

<p align="center">
  <a href="https://github.com/Amrit-mishra07/compressit/actions/workflows/ci.yml"><img src="https://github.com/Amrit-mishra07/compressit/actions/workflows/ci.yml/badge.svg" alt="CI status" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--only-2348D6?style=flat" alt="License: AGPL-3.0-only" /></a>
  <img src="https://img.shields.io/badge/processing-on--device%20WASM-0F7A55?style=flat" alt="Processing: on-device WASM" />
  <img src="https://img.shields.io/badge/node-%3E%3D20.19.0-14213D?style=flat" alt="Node >= 20.19.0" />
  <img src="https://img.shields.io/badge/languages-EN%20%7C%20HI-9A5B00?style=flat" alt="Languages: EN | HI" />
</p>

<p align="center">
  <a href="#how-it-works">How it works</a> ·
  <a href="#presets-and-edge-cases">Presets</a> ·
  <a href="#privacy-and-security">Privacy</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#benchmarks">Benchmarks</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#deployment">Deployment</a> ·
  <a href="#known-limits-and-faq">Limits &amp; FAQ</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/screenshots/image-desktop-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/screenshots/image-desktop-light.png" />
    <img src="./docs/screenshots/image-desktop-light.png" alt="compressit 2-column laptop workspace showing photo-12mp.jpg compressed under 100 KB with Refresh icon, Form preset explainer, and branded SelectField" width="720" />
  </picture><br />
  <sub>Synthetic <code>photo-12mp.jpg</code> under decimal 100 KB in the 2-column laptop workspace (top-right Refresh icon, <code>Form preset</code> explainer, branded <code>SelectField</code>; gauge shows binary 97.7 KiB ceiling as 97.7 KB).</sub>
</p>

---

## How it works

A single `FormRule` drives presets, parsing, checks, optimisation, verification, and the gauge.

1. **Set the rule.** Pick a preset, paste text like `"JPG, 200×230 px, 20–50 KB"`, or set a max size.
2. **Inspect locally.** Magic bytes check format, EXIF rotation, colour profile, filename, and PDF locks.
3. **Optimise and verify.** Workers search settings on-device and verify the output or report the blocker.

> [!NOTE]
> **KB ambiguity:** Portals define `1 KB` as `1,000` or `1,024` bytes. Outputs stay inside `[minKB × 1024, maxKB × 1000]` bytes so both pass; conflicts trigger `kbWindowConflict`. UI sizes display `1 KB = 1,024 B`.

---

## More views

<p align="center">
  <img src="./docs/screenshots/pdf-desktop-light.png" alt="compressit PDF result view showing photo-heavy.pdf compressed under 200 KB with kept capabilities" width="680" /><br />
  <sub>Synthetic <code>photo-heavy.pdf</code> under decimal 200 KB via <code>surgical-images</code> (gauge shows binary 195.3 KiB ceiling as 195.3 KB).</sub>
</p>

<table align="center">
  <tr>
    <td align="center"><img src="./docs/screenshots/image-mobile-light.png" alt="compressit mobile image result view in light mode" width="260" /><br /><sub>Mobile <code>/image</code> (light mode)</sub></td>
    <td align="center"><img src="./docs/screenshots/image-hindi-mobile.png" alt="compressit mobile Hindi interface rendered in Anek Devanagari" width="260" /><br /><sub>Mobile <code>/hi/image</code> (Anek Devanagari)</sub></td>
  </tr>
</table>

<details>
<summary>Landing screen view</summary>

<p align="center">
  <img src="./docs/screenshots/image-empty-light.png" alt="compressit empty 2-column landing screen on /image with dropzone, Hit the limit strip, Form preset explainer, and branded SelectField" width="720" /><br />
  <sub>Empty <code>/image</code> 2-column landing view showing the Compress/Check toggle, dropzone, quiet <code>Hit the limit</code> strip, <code>Form preset</code> explainer, branded <code>SelectField</code>, and quick size targets.</sub>
</p>

</details>

---

## Presets and edge cases

Caps: **30/15 images** and **150/30 MiB PDFs** (desktop/mobile). **20** prerendered EN and `/hi/*` routes (`/` → `/image`, `/hi` → `/hi/image`, 8 SEO limit pages per language, localised 404), offline shell, and Android Share Target (`POST /share-target`).

### Built-in image presets

IBPS CRP PO/MT-XVI (2026) verified `2026-12-22` vs [photo_upload_guide.pdf][ibps-guide] (metadata `2026-06-30`). PDF quick targets: `100 KB`, `200 KB`, `500 KB`, `1 MB`, `2 MB`, `5 MB` (decimal).

| Preset | Pixels | Size band | Format / DPI | Notes |
| --- | --- | --- | --- | --- |
| IBPS photograph | `200×230` | `20–50 KB` (`20,480–50,000 B`) | JPG, `200 DPI` | `#FFFFFF`; binarisation off |
| IBPS signature | `140×60` | `10–20 KB` (`10,240–20,000 B`) | JPG, `200 DPI` | `#FFFFFF`; optional Sauvola |
| IBPS thumb | `240×240` | `20–50 KB` (`20,480–50,000 B`) | JPG, `200 DPI` | `#FFFFFF`; hard-blocked |
| IBPS declaration | `800×400` | `50–100 KB` (`51,200–100,000 B`) | JPG, `200 DPI` | `#FFFFFF`; optional Sauvola |
| Form photo | Keep / resize | `<= 100 KB` (`100,000 B`) | JPG | Generic |
| Signature | Keep / resize | `<= 20 KB` (`20,000 B`) | JPG | Generic; optional Sauvola |
| Email image | Keep / resize | `<= 1 MB` (`1,000,000 B`) | JPG / PNG / WebP | Generic |

> [!IMPORTANT]
> Check your form's own limits. Exam boards update upload rules between cycles.

### Form edge cases

| Failure mode | Portal issue | Handling |
| --- | --- | --- |
| Spoofed extension | HEIC as `.jpg` | Magic-byte detection ignores extension/MIME |
| Under min KB | Small signatures | Raises quality + `4:4:4`, then capped `COM` pad (≤`65,533 B`) |
| EXIF rotation | Sideways strip | Bakes orientation once; lossless strip if already compliant |
| Colour & alpha | CMYK, P3, 16-bit | White fill for alpha→JPG; converts to sRGB (`jpeg-js` CMYK) |
| Progressive JPEG | Legacy parsers | Emits baseline sequential JPEGs; warns on progressive |
| Large / animated | Crashes / frames | Refuses `> 64 MP` / `16,384 px`; WASM >`16,777,216 px`; APNG/WebP warn |
| Thumb threshold | Lost ridges | Hard-blocks Sauvola on thumbs and photos |
| Risky filenames | Non-ASCII / spaces | Flags names; ASCII rename and store-mode ZIP (`fflate`) |
| Complex PDFs | Signatures / forms | Explicit opt-in before breaking; notes xref recovery |
| Devanagari PDF | Broken conjuncts | NFC `textDiff.ts` guard (`>= 0.995`, no new `\uFFFD`) |

### Workspace and discovery

| Feature | Details |
| --- | --- |
| Responsive layout | 2-column laptop/desktop workspace (`>=1024px`, `1120px` max, `42px` fine-pointer targets); tablet (`768–1023px`) centred `760px` (`48px` touch targets) |
| Branded `SelectField` | Progressive `appearance: base-select` (`@supports not` fallback for Firefox) with option descriptions on 5 of 6 selects (label-only compare page in PDF results) |
| Live re-compress | `250 ms` debounced re-run on setting changes, top-right Refresh icon, preset explainer, and `presetOverriddenByRule` note when a size rule + `Make it under` override `Smallest / Balanced / Sharpest` |
| Quiet extras | CSP-safe `Hit the limit` mini-game on empty `/image` (`LimitGame.tsx`, CSSOM custom properties, zero inline `style=`); `Made by Amritanshu` footer credit |
| SEO & AI readiness | `/llms.txt` & `/llms-full.txt`, `WebApplication` / `FAQPage` / `HowTo` JSON-LD (plus `BreadcrumbList` with `SITE_URL`), `#popular-limits` links, passive `google-site-verification` meta tag, and URL deep links |

<details>
<summary>Prerendered routes (20) and URL query-parameter deep links</summary>

Each EN base path below has a matching `/hi/*` Hindi sibling (`20` prerendered routes total, all linked from `#popular-limits` for SEO landing pages):

- **Core:** `/image`, `/pdf`
- **Image limits:** `/compress-image-to-20kb`, `/compress-image-to-50kb`, `/compress-image-to-100kb`, `/compress-image-to-200kb`, `/compress-image-to-1mb` (`1,000,000 B`)
- **PDF limits:** `/compress-pdf-to-100kb`, `/compress-pdf-to-200kb`, `/compress-pdf-to-500kb`

**Deep-link parameters** (`src/utils/urlRuleParams.ts`; `?shared=1` is ignored):

- **Image preset:** `/image?preset=<id>` (`ibps-po-photo`, `ibps-po-signature`, `ibps-po-thumb`, `ibps-po-declaration`, `generic-form-photo`, `generic-signature`, `generic-email`)
- **Image custom rule:** `/image?max=<val>[b|kb|mb]` (`1,024–50,000,000 B`, default `kb`; required without a valid `preset`) plus optional `min` (`0–50,000,000 B`), `w`/`h` (`1–16,384 px`), `dpi` (`36–1,200`), `format` (`jpg`/`jpeg`/`png`/`webp`), and `gray` (`1`/`true`)
- **PDF target:** `/pdf?max=<val>[b|kb|mb]` (`10,000–150,000,000 B`, default `kb`)

</details>

---

## Privacy and security

- **Local only:** Files and PDF passwords stay on-device; zero upload endpoints, accounts, ads, analytics, AI calls, external `fetch()`, or `document.cookie` writes.
- **Browser storage:** `localStorage` (`compressit_has_success`), `sessionStorage` (banner dismissal), `IndexedDB` (`compressit-share-target`, deleted after read), and `Cache API` (`compressit-gs-v1`, `compressit-runtime-assets-v1`, `compressit-pdfjs-v1`).
- **Optional fetch:** Same-origin `gs.wasm` loads once only when built-in PDF engines fall short and the user allows it.

| Check | Expected |
| --- | --- |
| Network tab | Same-origin static assets only (plus optional `gs.wasm`); no uploads |
| Offline reload | App shell opens offline after the service worker activates |
| CSP (`public/_headers`) | `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self' blob:; img-src 'self' blob: data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'` |
| Playwright E2E | Zero CSP, console, page, or external-request errors |

---

## Architecture

```mermaid
flowchart LR
    UI["React UI (EN / HI)"] --> Rules["FormRule parser & checker"]
    UI --> ImgW["Image Web Worker"]
    UI --> Heic["Main-thread HEIC (heic-to/csp)"]
    UI --> PdfW["PDF Worker (fresh per run)"]
    ImgW --> Codecs["MozJPEG, libwebp, oxipng, quantette, upng-js"]
    PdfW --> PdfStack["pdf-lib, pdf.js & ssimulacra2.wasm"]
```

```mermaid
flowchart LR
    Inspect["Inspect PDF structure & guards"] --> Lossless["lossless-cleanup"]
    Lossless --> Surgical["surgical-images (default)"]
    Surgical --> Optional["ghostscript / mrc-scan (if eligible)"]
    Optional --> Raster["rasterize-smallest (opt-in only)"]
    Raster --> Verify["Pixel & NFC Devanagari verifier"]
```

| Decision | Why |
| --- | --- |
| `FormRule` (`src/types/index.ts`) | Stops parser, checker, gauge, and optimiser drifting |
| KB window (`src/core/bytes.ts`) | Meets `1,000 B` and `1,024 B` definitions or warns |
| Joint search (`src/optimize/joint.ts`) | Tunes scale, quality, chroma, greyscale; presets `50`/`70`/`85` SSIM2 |
| Allocator (`src/pdf/allocator.ts`) | Max-min floor `T*`, then greedy `dScore / dBytes` upgrades |
| Fresh GS `Module` (`gsLoader.ts`) | Avoids OOB traps; `/QFactor` since `-dJPEGQ` is ignored in `10.06.0` |
| NFC diff (`src/pdf/textDiff.ts`) | Prevents NFKC/NFKD hiding ligature loss; new `\uFFFD` only |
| Cache & HEIC (`sw.ts`, `heic-main.ts`) | Single-owner `compressit-gs-v1`; `heic-to/csp` (`libheif 1.23.7`) |

<details>
<summary>Repository layout, PWA caching and WASM internals</summary>

```text
compressit/
├── .github/workflows/ci.yml      # CI: pdf:assets, typecheck, unit tests, build
├── brand-source/                 # 8 original source assets (not deployed)
├── docs/
│   ├── benchmarks/               # Benchmark report (Markdown + JSON)
│   └── screenshots/              # README screenshots (synthetic fixtures only)
├── public/
│   ├── _headers                  # HTTP CSP and cache headers for static hosts
│   ├── brand/                    # Deployed SVGs, mascot WebPs, og-image.png (1200×630)
│   ├── icons/                    # 180/192/512 and maskable PNG icons
│   ├── favicon.{ico,svg}         # Browser favicons
│   ├── manifest.webmanifest      # Web app manifest (image and PDF) and Android share target
│   ├── robots.txt                # Base robots file (prerender adds Sitemap when SITE_URL is set)
│   ├── llms.txt                  # Concise AI/agent reference (3,856 B)
│   ├── llms-full.txt             # Extended AI/agent reference (8,229 B)
│   ├── pdfjs/                    # Gitignored pdf.js assets (copied by pdf:assets)
│   └── wasm/                     # Prebuilt ssimulacra2.wasm & quantette.wasm (+ gitignored gs/)
├── scripts/                      # copy-pdf-assets, prerender, serve-dist, bench, corpus generators
├── src/
│   ├── App.tsx                   # Routes, redirects (/ -> /image, /hi -> /hi/image), 404
│   ├── main.tsx                  # Client entry point
│   ├── entry-prerender.tsx       # Static HTML prerender entry point
│   ├── sw.ts                     # Workbox injectManifest service worker
│   ├── codecs/                   # Replaceable image codecs, quantisers, heic-to/csp split
│   ├── components/               # Header, MascotArt, InfoSections, SelectField, LimitGame, pdf/*
│   ├── core/                     # FormRule model, parser, checker, metadata, safety
│   ├── data/                     # presets.ts & seoRoutes.ts (20 prerendered routes)
│   ├── hooks/                    # Processors, PWA lifecycle, Wake Lock, beforeunload guards
│   ├── i18n/                     # en.ts + lazy Hindi bundle (hi.ts, hi/)
│   ├── optimize/                 # Joint search, classify, crop, signature, perspective.ts
│   ├── pdf/                      # Engines, allocator, verifier, textDiff, CCITT G4, imagesToPdf, splitPdf
│   ├── routes/                   # ImageRoute, PdfRoute, NotFoundRoute
│   ├── styles/                   # Design tokens, dark mode, responsive layout
│   ├── types/                    # codecs.ts, index.ts, pdf.ts, worker.ts
│   ├── utils/                    # browser, device, download, qualityWords, shareTarget, urlRuleParams, zip
│   └── worker/                   # Image and PDF Web Workers
├── tests/
│   ├── corpus/                   # Committed synthetic corpus manifests (zero PII)
│   ├── e2e/                      # Playwright specs: stage1, pdf, stage3
│   └── integration/              # 3 corpus/property integration test suites
├── wasm/                         # Rust sources for ssimulacra2-wasm & quantette-wasm
├── index.html
├── playwright.config.ts
├── tsconfig.{json,app.json,node.json,sw.json}
├── vite.config.ts
├── vitest.config.ts
├── LICENSE                       # AGPL-3.0-only
└── THIRD_PARTY_NOTICES.md        # Single source of truth for deps, crates, fonts & runtime assets
```

- **Service worker (`vite-plugin-pwa@2.0.0`, `injectManifest`):** Precaches **26 entries (`1,526.42 KiB` / `1,563,050 B`)** including the app shell, brand SVGs, mascot WebPs, and `assets/hi-*.js`. Excludes `brand/og-image.png`, `llms.txt`, `llms-full.txt`, all `.wasm`, `gs.wasm`, `heic-to`, `pdf.worker`, `pdf-`, and `pdfjs/`. **Caveat:** only `index.html` (`1,521 B`) is precached — none of the 20 prerendered `<route>/index.html` files are precached because `scripts/prerender.mjs` runs after `vite build`; offline navigations fall back to `/index.html`.
- **Runtime caches (`CacheFirst`, 30 days, `purgeOnQuotaError: true`):** `compressit-runtime-assets-v1` (`maxEntries: 40`) caches lazy codecs/WASM; `compressit-pdfjs-v1` (`maxEntries: 220`) caches static `pdf.js` files; `compressit-gs-v1` is owned solely by `gsLoader.ts` (`\0asm`-checked streaming fetch).
- **Zero-import Rust WASM:** `public/wasm/ssimulacra2.wasm` (`44,673 B` / `43.63 KiB`) builds `ssimulacra2@0.5.1` + `yuvxyb@0.4.2` with vendored `v_frame@0.3.9` patched to drop an unused `#[wasm_bindgen]` attribute ([PATCH.md](./wasm/ssimulacra2-wasm/vendor/v_frame/PATCH.md)). `public/wasm/quantette.wasm` (`78,114 B` / `76.28 KiB`) builds `quantette@0.6.0` OKLab Wu (`BinnerU8x3<64, 64, 64>`) + deterministic k-means (`seed=0`) for opaque PNGs; semi-transparent PNGs route to `upng-js` because `quantette` is RGB-only.
- **Worker rendering & memory:** `src/pdf/pdfjsRuntime.ts` runs `pdfjs-dist@6.5.438` in single-thread fake-worker mode with `disableFontFace: true` when `document` is absent or non-HTTP so `OffscreenCanvas` avoids tofu boxes. Concurrency caps at `1` on iOS/iPadOS or `<= 4 GB` / unknown device memory, otherwise `3`.
- **PDF engine specifics:** `surgical-images` pairs `/SMask` streams via union-find, enforces `INK_OVERLAP_MIN = 0.85` on text-like images where feasible, and checks JPEG `SOF` component count before declaring `/DeviceGray`. `mrc-scan` picks the smaller lossless `CCITTFaxDecode` `/K -1` or packed 1-bit `FlateDecode` mask while keeping `3 Tr` OCR text. `rasterize-smallest` requires explicit opt-in.
- **Core helper exports:** `imagesToPdf.ts` and `splitPdf.ts` are re-exported from `src/pdf/index.ts`; `src/optimize/perspective.ts` is not re-exported from `src/optimize/index.ts`.
- **HTML, manifest & structured data:** `index.html` and `public/manifest.webmanifest` descriptions both cover image and PDF compression. `index.html` carries a passive `google-site-verification` meta tag (zero scripts, external requests, cookies, or CSP change), and `scripts/prerender.mjs` emits `WebApplication`, `FAQPage`, and `HowTo` JSON-LD on all 20 routes (plus `BreadcrumbList` on the 16 SEO landing pages and `<link rel="sitemap">` when `SITE_URL` is set).

</details>

---

## Benchmarks

- **Images ([stage1-benchmark.md](./docs/benchmarks/stage1-benchmark.md), Node `v26.7.0`):** Joint **16/16** vs quality-only **10/16** (`10` higher, `0` lower, `6` tied ±`0.15` SSIM2 at `<= 1600 px`).
- **PNG split (20 pairs):** Opaque **15** (`quantette.wasm`): L2 **11–4** (`0.979`), SSIM2 **14–0** (`+0.90`). Alpha **5**: `upng-js` **5–0**.
- **Ghostscript stress (`ghostscript.test.ts`):** **26/26** runs (`3,035 ms`, 0 OOB traps, fresh instances).

### PDF corpus (`tests/integration/pdf-corpus.test.ts`)

| Fixture | Target | Output (% orig) | Engine | Outcome / SSIM2 |
| --- | --- | ---: | --- | --- |
| `photo-heavy.pdf` | `500 KB` | `476,489 B` (`28.1%`) | `surgical-images` | `met-target` / `74.25` |
| `photo-heavy.pdf` | `200 KB` | `186,390 B` (`11.0%`) | `surgical-images` | `met-target` / `70.34` |
| `smask-image.pdf` | `200 KB` | `54,028 B` (`7.0%`) | `surgical-images` | `met-target` / `95.25` |
| `long-scan.pdf` | `500 KB` | `940,798 B` (`35.9%`) | `surgical-images` | `over-target` / `53.73` |
| `ocr-scan.pdf` | `100 KB` | `91,877 B` (`23.8%`) | `surgical-images` | `met-target` / `52.69` |
| `digital-vector.pdf` | `25 KB` | `52,991 B` (`98.8%`) | `lossless-cleanup` | `over-target` / `100.00` |
| `gray-flate.pdf` | `30 KB` | `12,811 B` (`18.8%`) | `surgical-images` | `met-target` / `93.52` |

All 7 runs passed `verifyPdfCandidate`.

<details>
<summary>Detailed image deltas, preset calibration and deferred experiments</summary>

Source: [docs/benchmarks/stage1-benchmark.md](./docs/benchmarks/stage1-benchmark.md) (`2026-12-22T12:10:31.820Z`, `linux-x64`). Output and baseline sizes below are binary `KiB` (`1,024 B`, labelled `KB` in `bench.ts`); rules use the KB window above. Default `budgetMs` is a soft `3,000 ms`: `timedOut: true` cases ran `3,122–6,187 ms` wall time because in-flight encodes finish after the deadline. Node sweep (including `48 MP`) peaked at **`2,615.7 MiB` RSS** (`486.7 MiB` ArrayBuffers). Mean quantise time across all 20 PNG pairs: `quantette.wasm` **`110.3 ms`** vs `upng-js` **`156.4 ms`**.

| Case | Rule | Joint optimiser | Quality-only baseline |
| --- | --- | --- | --- |
| `photo-12mp` | `<= 20 KB` | `18.3 KiB` OK (`436×327 q86`, SSIM2 `58.0`) | `75.0 KiB` FAIL (`-27.7`) |
| `photo-12mp` | `<= 50 KB` | `43.9 KiB` OK (`1001×750 q75`, SSIM2 `71.3`) | `75.0 KiB` FAIL (`-27.7`) |
| `photo-12mp` | `<= 100 KB` | `90.6 KiB` OK (`1415×1061 q80`, SSIM2 `78.3`) | `96.3 KiB` OK (`23.3`) |
| `photo-12mp` | `<= 200 KB` | `179.8 KiB` OK (`1600×1200 q90`, SSIM2 `86.8`) | `191.3 KiB` OK (`71.8`) |
| `photo-48mp` | `<= 100 KB` | `87.7 KiB` OK (`1415×1061 q84`, SSIM2 `82.6`) | `289.0 KiB` FAIL (`-24.1`) |
| `photo-48mp` | `<= 200 KB` | `181.5 KiB` OK (`1600×1200 q93`, SSIM2 `90.5`) | `289.0 KiB` FAIL (`-24.1`) |
| `small-clean-sig` | `140×60`, `10–20 KB` | `10.0 KiB` OK (COM pad `6,657 B`, SSIM2 `96.6`) | `3.1 KiB` FAIL |
| `signature-shadowed` | `140×60`, `10–20 KB` | `10.0 KiB` OK (COM pad `3,669 B`, SSIM2 `95.8`) | `5.8 KiB` FAIL |

- **Alpha PNG detail:** On `5` semi-transparent pairs (`transparent-logo.png`), `upng-js` scored `65.5–95.2` SSIM2 vs `-27.7` to `-27.6` for `quantette.wasm`.
- **Preset floors (`50` / `70` / `85`):** Photos & scan (`photo-gps-meta.jpg`, `photo-12mp.jpg`, `marksheet-scan.png`): `51.4–58.7` / `70.1–71.8` / `85.2–87.1`. UI/graphics/signature/thumb: `screenshot-ui.png` (`68.7` / `87.2` / `87.2`), `flat-graphic.png` (`85.9` across all three), `signature-shadowed.jpg` (`83.9` / `82.8` / `86.3`), `thumb-impression.jpg` (`57.9` / `71.4` / `86.2`).
- **Deferred (not added to `package.json`):** Read-only checks evaluated `@winrisef/jpegli-wasm@0.1.1` against MozJPEG (`photo-12mp.jpg`, 4:2:0, 9-tile `256×256` SSIMULACRA2): `jpegli` was `4.4×–8.6×` faster across Q70–Q92 (`5.7×–8.6×` and `-4.6%` to `-16.8%` smaller at Q85–Q92; `148 KiB` raw / `59.0 KiB` gz vs `246 KiB` raw / `59.9 KiB` gz), but remains deferred because it is a `0.1.1` single-maintainer encode-only wrapper using Butteraugli distance without a `grayscale` flag or `wasmBinary` argument. WebGPU SSIMULACRA2 scoring is deferred (no maintained WGSL/WebGPU package found as of `2026-12-08`).

</details>

---

## Quick start

Node `>=20.19.0` (CI uses `22`). Exact dependency versions; `pdf:assets` runs before `dev`, `build`, and `test`.

```sh
npm install
npm run dev     # Starts Vite after copying PDF/GS assets
npm test        # Runs Vitest suites
npm run build   # Builds dist/ and prerenders 20 EN/HI routes
```

### Where to extend

| Task | Files | Check |
| --- | --- | --- |
| Form preset | `src/data/presets.ts`, `src/i18n/en.ts`, `src/i18n/hi/` | `npx vitest run src/i18n` |
| Codec / quantiser | `src/codecs/`, `src/codecs/registry.ts`, `THIRD_PARTY_NOTICES.md` | Codec unit tests |
| `PdfEngine` | `src/pdf/engines/`, `src/pdf/pipeline.ts`, `src/i18n/` | `pdf-corpus.test.ts` |
| SEO route | `src/data/seoRoutes.ts`, `src/i18n/` | `npm run build` |
| Rust WASM | `wasm/README.md` | Updated `.wasm` & notices |

<details>
<summary>Full scripts, copied runtime assets and CI verification</summary>

| Script | What it does |
| --- | --- |
| `npm run pdf:assets` | Copies Ghostscript and `pdf.js` assets from `node_modules/` into gitignored `public/` dirs |
| `npm run typecheck` | Runs `tsc -b --noEmit` |
| `npm run test:e2e` | Runs Playwright E2E against `dist/` via `scripts/serve-dist.mjs` (exact `public/_headers`) |
| `npm run corpus` | Regenerates synthetic image corpus (`python3 scripts/generate-corpus.py`) |
| `npm run bench` | Regenerates `docs/benchmarks/stage1-benchmark.{md,json}` |

PDF corpus fixtures are generated with `scripts/generate-pdf-corpus.mjs` and `scripts/generate-pdf-corpus-py.py` (no npm script).

**Assets copied by `npm run pdf:assets`:**
- `public/wasm/gs/`: `2` files, `15,571,079 B` (`gs.js` `38,034 B`, `gs.wasm` `15,533,045 B` / `14.81 MiB` / `15.53 MB`)
- `public/pdfjs/cmaps/`: `169` files, `1,167,747 B`
- `public/pdfjs/standard_fonts/`: `16` files, `798,046 B`
- `public/pdfjs/iccs/`: `2` files, `15,017 B`
- `public/pdfjs/wasm/`: `9` files, `440,048 B` (`jbig2.wasm` `103,671 B`, `openjpeg.wasm` `220,817 B`, `qcms_bg.wasm` `96,589 B`, plus 6 licence files)
- `quickjs-eval.*`, `*_nowasm_fallback.js`, `LICENSE_QUICKJS`, and `LICENSE_PDFJS_QUICKJS` are excluded and pruned.

**CI and test inventory:**
- `.github/workflows/ci.yml` runs `npm ci --no-audit --no-fund`, `npm run pdf:assets`, `npm run typecheck`, `npx vitest run` **excluding** `tests/integration/**` and the 3 fixture-reading unit tests (`src/pdf/__tests__/surgicalImages.test.ts`, `src/pdf/__tests__/splitPdf.test.ts`, `src/codecs/__tests__/codecs.test.ts`), and `npm run build` with `VITE_SOURCE_URL`. Playwright E2E runs locally only.
- Repository test suite contains **40 `.test.ts` files** (**37** under `src/` + **3** under `tests/integration/`, including `src/utils/__tests__/urlRuleParams.test.ts`) and **3 Playwright E2E specs** (`stage1.spec.ts`, `pdf.spec.ts`, `stage3.spec.ts`). Live CI status is shown by the badge above.

</details>

---

## Deployment

Host `dist/` somewhere supporting [public/_headers](./public/_headers) (Cloudflare Workers static assets, Cloudflare Pages, Netlify), not GitHub Pages (see FAQ). Live deployment: [compressit.amritanshu8415.workers.dev](https://compressit.amritanshu8415.workers.dev).

- **Build:** `npm run build` (Node `22`; min `20.19.0`).
- **Output:** `dist/` (`270` files, `26.35 MiB` / `27.63 MB`; `271` when `SITE_URL` emits `sitemap.xml`; largest file `gs.wasm` at `14.81 MiB`, under Cloudflare's `25 MiB` cap). Copies `LICENSE`, `THIRD_PARTY_NOTICES.md`, `llms.txt`, and `llms-full.txt`.

| Variable | Effect |
| --- | --- |
| `VITE_SOURCE_URL` | Sets UI source-code link (none hardcoded). |
| `SITE_URL` | Optional origin for canonical/OG/Twitter tags, `<link rel="sitemap">`, `appNode.url`, `BreadcrumbList` JSON-LD (16 SEO landing pages), `sitemap.xml`, and `Sitemap:` in `robots.txt`. |

---

## Known limits and FAQ

### Testing gaps
- **Emulated mobile:** `360×780`–`390×844` Chromium only; no physical iOS/Android OOM tests.
- **Chromium only:** Safari, Firefox, and Brave are untested end-to-end.
- **No real `.heic` fixture:** `fake-heic-renamed.jpg` is header-only; camera HEIC decode untested.
- **Synthetic OS/webview:** Share sheet, install prompt, in-app webviews, and Wake Lock untested on hardware.

### Technical tradeoffs
- **HEIC privacy noise:** Canvas noise makes `heic-to/csp` fail closed rather than emit corrupted pixels.
- **`quantette.wasm` grey cap:** Neutral images (`R == G == B`) cap `65..=255` colours at `64` (`256` is lossless).
- **Memory:** `48 MP` Node sweep peaked at `2,615.7 MiB` RSS; mobile PDF analysis briefly holds dual buffers.
- **`mrc-scan` shadow shift:** Rejected on `ocr-scan.pdf` (`72,013 B`, `worstPageScore: -64.21`); `surgical-images` hit `91,877 B`.
- **`rasterize-smallest` floor:** `photo-heavy.pdf` at `150 KB` scored `29.66` vs `30` (`136,875 B`).
- **Ghostscript Devanagari:** `pdfwrite` mangles `hindi-text.pdf` (`परीक्षण` → `परी्ቌण`); caught at `0.995` floor (ignoring `31` pre-existing Cairo `\uFFFD`).
- **Bundles & unwired core:** Duplicate `pdf.worker-*.js` (`1.19 MiB`, `825.96 KiB`) and `jpeg-js-*.js` (`19,838 B`, `19,836 B`); shared `gsLoader` abort signal; `imagesToPdf.ts`, `splitPdf.ts`, and `perspective.ts` have unit tests only.

<details>
<summary>FAQ and troubleshooting</summary>

**Why not GitHub Pages?**
GitHub Pages cannot serve custom HTTP `Content-Security-Policy` headers. `<meta>` CSP tags do not enforce `frame-ancestors` or dedicated worker scripts.

**Why is `dist/` ~26 MiB?**
Self-hosted Ghostscript `gs.wasm` accounts for `14.81 MiB`, and copied `pdf.js` cmaps, fonts, ICC profiles, and codecs add ~`2.3 MiB`. None of those files are precached on initial load.

**Why did my HEIC fail to convert?**
Native decoding is tried first, then CSP-safe `heic-to/csp`. In browsers that inject canvas privacy noise, readback fails closed to avoid writing corrupted pixels. Re-export as JPG/PNG or try another browser.

**Can it compress signed or password-locked PDFs?**
Open passwords unlock PDFs locally in memory and are never stored; the output is unlocked. Signed PDFs are blocked by default because any edit invalidates cryptographic signatures.

**Why is a PDF still over my target?**
Embedded fonts, vector content, attachments, or passthrough images form an irreducible floor. The UI reports the exact contributors before offering opt-in rasterisation or suggesting splitting the file.

**Does offline mode include Ghostscript?**
No. Offline reload covers the precached app shell and built-in image/PDF engines; `gs.wasm` is cached in `compressit-gs-v1` only after its first permitted fetch.

</details>

---

## Licence and notices

**`AGPL-3.0-only`** — [LICENSE](./LICENSE) (copyright header template pending completion). `@okathira/ghostpdl-wasm@1.1.0` (Ghostscript `10.06.0`, `AGPL-3.0-or-later`) and `heic-to@1.6.7` (`libheif 1.23.7`, `LGPL-3.0`) are compatible.

[THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) lists every exact npm dependency, Rust crate, font, and runtime asset — including `@jsquash/{jpeg@1.6.0,oxipng@2.3.0,resize@2.1.1,webp@1.5.0}`, `@cantoo/pdf-lib@2.11.1`, `pdfjs-dist@6.5.438`, `vite-plugin-pwa@2.0.0`, `workbox-*@7.4.1`, `ssimulacra2@0.5.1`, patched `v_frame@0.3.9`, and `quantette@0.6.0`.

[ibps-guide]: https://ibpsreg.ibps.in/crppoxvijun26/uploads/loadpdf.php?file=k7m5p+fQ15erzNvj0OHb09Pb2JeEcNvImGKn6KK2rL1x&t=1LHArOLA2di0yczXwNDa083LmNWypw==
