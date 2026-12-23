# Stage 1 Benchmark Report

- Generated: 2026-12-22T12:10:31.820Z
- Runtime: Node v26.7.0 (linux-x64)
- Wasm binaries: MozJPEG (`@jsquash/jpeg`), WebP (`@jsquash/webp`), Oxipng (`@jsquash/oxipng`), Resize (`@jsquash/resize`), `public/wasm/quantette.wasm`, `public/wasm/ssimulacra2.wasm`
- Peak RSS: **2615.7 MB** (peak ArrayBuffers: **486.7 MB**)

## 1. Joint Optimiser vs Quality-Only Baseline

- Rules met: **Joint 16/16** vs **Baseline 10/16**
- SSIMULACRA2 at fair reference size (max long side 1600 px): Joint strictly higher on **10**, lower on **0**, tied within ±0.15 on **6**

| Case | Source | Class | Rule | Base Bytes (OK?) | Base SSIM2 | Base ms | Joint Bytes (OK?) | Joint Dims / Params | Joint SSIM2 | Δ SSIM2 | Ink | Joint ms | COM Pad |
|---|---|---|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|
| `photo-12mp-20kb` | 4000x3000 | photo | ≤20 KB free | 75.0 KB (N) | -27.7 | 1270 | 18.3 KB (Y) | 436x327 q86 4:2:0 (cap) | 58.0 | +85.7 | n/a | 3323 | 0 B |
| `photo-12mp-50kb` | 4000x3000 | photo | ≤50 KB free | 75.0 KB (N) | -27.7 | 1181 | 43.9 KB (Y) | 1001x750 q75 4:2:0 (cap) | 71.3 | +99.0 | n/a | 3572 | 0 B |
| `photo-12mp-100kb` | 4000x3000 | photo | ≤100 KB free | 96.3 KB (Y) | 23.3 | 2770 | 90.6 KB (Y) | 1415x1061 q80 4:2:0 (cap) | 78.3 | +55.0 | n/a | 4889 | 0 B |
| `photo-12mp-200kb` | 4000x3000 | photo | ≤200 KB free | 191.3 KB (Y) | 71.8 | 3464 | 179.8 KB (Y) | 1600x1200 q90 4:2:0 (cap) | 86.8 | +15.0 | n/a | 6148 | 0 B |
| `photo-48mp-100kb` | 8000x6000 | photo | ≤100 KB free | 289.0 KB (N) | -24.1 | 3102 | 87.7 KB (Y) | 1415x1061 q84 4:2:0 (cap) | 82.6 | +106.7 | n/a | 5737 | 0 B |
| `photo-48mp-200kb` | 8000x6000 | photo | ≤200 KB free | 289.0 KB (N) | -24.1 | 2965 | 181.5 KB (Y) | 1600x1200 q93 4:2:0 (cap) | 90.5 | +114.7 | n/a | 6187 | 0 B |
| `marksheet-50kb` | 1200x1600 | document | ≤50 KB free | 48.4 KB (Y) | 44.9 | 890 | 46.3 KB (Y) | 1200x1600 q17 4:4:4 gray (cap) | 45.4 | +0.5 | 0.960 | 3290 | 0 B |
| `marksheet-100kb` | 1200x1600 | document | ≤100 KB free | 89.8 KB (Y) | 66.8 | 1010 | 86.1 KB (Y) | 1200x1600 q54 4:4:4 gray (cap) | 69.5 | +2.6 | 0.981 | 3344 | 0 B |
| `marksheet-200kb` | 1200x1600 | document | ≤200 KB free | 179.9 KB (Y) | 81.1 | 1181 | 179.9 KB (Y) | 1200x1600 q84 4:2:0 (base) (cap) | 81.1 | +0.0 | 0.991 | 3122 | 0 B |
| `screenshot-50kb` | 1280x800 | screenshot | ≤50 KB free | 48.1 KB (Y) | 100.0 | 1133 | 48.1 KB (Y) | 1280x800 lossless (base) | 100.0 | +0.0 | 1.000 | 1640 | 0 B |
| `screenshot-100kb` | 1280x800 | screenshot | ≤100 KB free | 48.1 KB (Y) | 100.0 | 814 | 48.1 KB (Y) | 1280x800 lossless (base) | 100.0 | +0.0 | 1.000 | 1541 | 0 B |
| `photo-gps-20-50kb-200x230` | 800x600 | photo | 20–50 KB 200x230 | 31.9 KB (Y) | 88.4 | 66 | 31.9 KB (Y) | 200x230 q100 4:2:0 (base) | 88.4 | +0.0 | n/a | 100 | 0 B |
| `small-clean-sig-10-20kb-140x60` | 420x180 | signature | 10–20 KB 140x60 | 3.1 KB (N) | 95.1 | 10 | 10.0 KB (Y) | 140x60 q100 4:4:4 | 96.6 | +1.4 | 1.000 | 41 | 6657 B |
| `signature-shadowed-10-20kb-140x60` | 600x240 | signature | 10–20 KB 140x60 | 5.8 KB (N) | 90.8 | 13 | 10.0 KB (Y) | 140x60 q100 4:4:4 | 95.8 | +5.0 | 0.998 | 30 | 3669 B |
| `thumb-impression-20-50kb-240x240` | 480x480 | document | 20–50 KB 240x240 | 36.0 KB (Y) | 92.0 | 68 | 36.0 KB (Y) | 240x240 q100 4:2:0 (base) | 92.0 | +0.0 | 0.995 | 150 | 0 B |
| `flat-graphic-50kb` | 600x400 | flat-graphic | ≤50 KB free | 10.1 KB (Y) | 100.0 | 353 | 10.1 KB (Y) | 600x400 lossless (base) | 100.0 | +0.0 | 1.000 | 705 | 0 B |

## 2. `quantette.wasm` vs `upng-js` PNG Quantizer Benchmark

**Honest verdict:** Split routing wins: `quantette.wasm` beats `upng-js` on opaque PNGs (higher SSIMULACRA2 and smaller/faster on most opaque cases), while `upng-js` must handle semi-transparent alpha PNGs (`quantette 0.6.0` is RGB-only and binarises alpha).

- Pairs tested: **20** (4 fixtures × 5 palette sizes; **15** opaque + 5 semi-transparent `transparent-logo.png`)
- **Opaque PNGs only (15 pairs — routed to `quantette` in `auto`)**: post-oxipng L2 size wins `quantette` **11** vs `upng` **4** (mean ratio `quantette/upng`: **0.979**); SSIMULACRA2 wins `quantette` **14** vs `upng` **0** (ties: **1**, mean Δ `quantette - upng`: **0.9**)
- All 20 pairs incl. semi-transparent `transparent-logo.png` (routed to `upng-js` in production): raw PNG size wins `quantette` **15** vs `upng` **5** (mean ratio: **0.872**); post-oxipng L2 wins `quantette` **16** vs `upng` **4** (mean ratio: **0.866**); SSIMULACRA2 wins `quantette` **14** vs `upng` **5** (ties: **1**, mean Δ: **-27.82**)
- Mean quantize time: `upng` **156.4 ms** vs `quantette` **110.3 ms**

| Fixture | Colors | UPNG Raw | UPNG Oxi | UPNG SSIM2 | UPNG ms | Quantette Raw | Quantette Oxi | Quantette SSIM2 | Quantette ms | Oxi Winner | Quality Winner |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| `flat-graphic.png` | 16 | 3.5 KB | 2.8 KB | 88.9 | 39 | 3.5 KB | 2.8 KB | 89.5 | 43 | upng | quantette |
| `flat-graphic.png` | 32 | 4.7 KB | 3.5 KB | 92.1 | 42 | 4.5 KB | 3.3 KB | 94.1 | 38 | quantette | quantette |
| `flat-graphic.png` | 64 | 5.4 KB | 4.0 KB | 95.6 | 25 | 5.2 KB | 3.9 KB | 96.3 | 55 | quantette | quantette |
| `flat-graphic.png` | 128 | 6.2 KB | 4.6 KB | 97.4 | 28 | 6.0 KB | 4.6 KB | 97.5 | 67 | quantette | quantette |
| `flat-graphic.png` | 256 | 6.6 KB | 4.9 KB | 97.7 | 26 | 6.8 KB | 5.3 KB | 98.0 | 116 | upng | quantette |
| `screenshot-ui.png` | 16 | 17.1 KB | 15.8 KB | 83.7 | 76 | 16.8 KB | 15.7 KB | 87.2 | 67 | quantette | quantette |
| `screenshot-ui.png` | 32 | 21.6 KB | 18.5 KB | 91.9 | 85 | 21.9 KB | 18.3 KB | 93.1 | 80 | quantette | quantette |
| `screenshot-ui.png` | 64 | 23.1 KB | 20.3 KB | 95.0 | 79 | 23.6 KB | 20.4 KB | 95.9 | 85 | upng | quantette |
| `screenshot-ui.png` | 128 | 25.2 KB | 22.2 KB | 96.4 | 83 | 25.6 KB | 23.3 KB | 96.5 | 113 | upng | quantette |
| `screenshot-ui.png` | 256 | 27.6 KB | 25.3 KB | 96.8 | 92 | 27.6 KB | 25.2 KB | 96.8 | 152 | quantette | tie |
| `transparent-logo.png` | 16 | 7.0 KB | 5.5 KB | 65.5 | 20 | 4.6 KB | 3.8 KB | -27.7 | 27 | quantette | upng |
| `transparent-logo.png` | 32 | 9.2 KB | 7.9 KB | 85.4 | 24 | 5.9 KB | 4.6 KB | -27.6 | 22 | quantette | upng |
| `transparent-logo.png` | 64 | 12.1 KB | 10.4 KB | 91.3 | 26 | 7.1 KB | 5.7 KB | -27.7 | 20 | quantette | upng |
| `transparent-logo.png` | 128 | 16.6 KB | 14.6 KB | 94.2 | 29 | 8.3 KB | 6.8 KB | -27.7 | 28 | quantette | upng |
| `transparent-logo.png` | 256 | 24.6 KB | 22.3 KB | 95.2 | 31 | 9.4 KB | 7.9 KB | -27.7 | 42 | quantette | upng |
| `marksheet-scan.png` | 16 | 396.3 KB | 367.6 KB | 80.4 | 348 | 366.4 KB | 335.0 KB | 83.1 | 180 | quantette | quantette |
| `marksheet-scan.png` | 32 | 595.3 KB | 540.2 KB | 88.5 | 585 | 586.9 KB | 523.5 KB | 88.7 | 332 | quantette | quantette |
| `marksheet-scan.png` | 64 | 850.0 KB | 799.7 KB | 91.0 | 580 | 859.5 KB | 798.2 KB | 91.5 | 253 | quantette | quantette |
| `marksheet-scan.png` | 128 | 1069.3 KB | 1014.1 KB | 93.0 | 456 | 1016.5 KB | 955.2 KB | 93.5 | 228 | quantette | quantette |
| `marksheet-scan.png` | 256 | 1280.7 KB | 1219.5 KB | 94.3 | 455 | 1107.4 KB | 1043.1 KB | 94.6 | 260 | quantette | quantette |

## 3. Quality Preset Floor Calibration (50 / 70 / 85)

| Fixture | Format | Class | Preset (Floor) | Original | Output | % Orig | Param | SSIM2 | Ink | Band | ms |
|---|---|---|---|---:|---:|---:|---|---:|---:|---|---:|
| `photo-gps-meta.jpg` | jpeg | photo | smallest (50) | 103.8 KB | 21.4 KB | 20.6% | q44 | 51.4 | n/a | visibly-softer | 1140 |
| `photo-gps-meta.jpg` | jpeg | photo | balanced (70) | 103.8 KB | 48.9 KB | 47.1% | q78 | 70.1 | n/a | very-close | 1417 |
| `photo-gps-meta.jpg` | jpeg | photo | sharpest (85) | 103.8 KB | 96.3 KB | 92.8% | q90 | 85.2 | n/a | looks-identical | 1492 |
| `photo-12mp.jpg` | jpeg | photo | smallest (50) | 1844.5 KB | 137.2 KB | 7.4% | q20 | 58.7 | n/a | visibly-softer | 5697 |
| `photo-12mp.jpg` | jpeg | photo | balanced (70) | 1844.5 KB | 191.3 KB | 10.4% | q30 | 71.8 | n/a | very-close | 5950 |
| `photo-12mp.jpg` | jpeg | photo | sharpest (85) | 1844.5 KB | 635.5 KB | 34.5% | q71 | 87.1 | n/a | looks-identical | 5205 |
| `marksheet-scan.png` | jpeg | document | smallest (50) | 2388.0 KB | 51.1 KB | 2.1% | q20 | 54.0 | 0.964 | visibly-softer | 3438 |
| `marksheet-scan.png` | jpeg | document | balanced (70) | 2388.0 KB | 91.1 KB | 3.8% | q58 | 70.3 | 0.983 | very-close | 4321 |
| `marksheet-scan.png` | jpeg | document | sharpest (85) | 2388.0 KB | 305.4 KB | 12.8% | q90 | 86.1 | 0.993 | looks-identical | 3834 |
| `screenshot-ui.png` | png | screenshot | smallest (50) | 59.5 KB | 14.7 KB | 24.7% | quantette | 68.7 | 0.984 | very-close | 3017 |
| `screenshot-ui.png` | png | screenshot | balanced (70) | 59.5 KB | 16.8 KB | 28.2% | quantette | 87.2 | 0.978 | looks-identical | 3163 |
| `screenshot-ui.png` | png | screenshot | sharpest (85) | 59.5 KB | 16.8 KB | 28.2% | quantette | 87.2 | 0.978 | looks-identical | 2288 |
| `flat-graphic.png` | png | flat-graphic | smallest (50) | 12.3 KB | 3.0 KB | 24.4% | quantette | 85.9 | 0.999 | looks-identical | 1799 |
| `flat-graphic.png` | png | flat-graphic | balanced (70) | 12.3 KB | 3.0 KB | 24.4% | quantette | 85.9 | 0.999 | looks-identical | 1777 |
| `flat-graphic.png` | png | flat-graphic | sharpest (85) | 12.3 KB | 3.0 KB | 24.4% | quantette | 85.9 | 0.999 | looks-identical | 1075 |
| `signature-shadowed.jpg` | jpeg | signature | smallest (50) | 30.3 KB | 25.6 KB | 84.5% | q88 | 83.9 | 0.928 | looks-identical | 594 |
| `signature-shadowed.jpg` | jpeg | signature | balanced (70) | 30.3 KB | 24.5 KB | 81.1% | q87 | 82.8 | 0.920 | very-close | 483 |
| `signature-shadowed.jpg` | jpeg | signature | sharpest (85) | 30.3 KB | 28.4 KB | 93.8% | q90 | 86.3 | 0.943 | looks-identical | 718 |
| `thumb-impression.jpg` | jpeg | document | smallest (50) | 57.8 KB | 11.4 KB | 19.8% | q23 | 57.9 | 0.918 | visibly-softer | 1164 |
| `thumb-impression.jpg` | jpeg | document | balanced (70) | 57.8 KB | 20.6 KB | 35.7% | q56 | 71.4 | 0.940 | very-close | 1425 |
| `thumb-impression.jpg` | jpeg | document | sharpest (85) | 57.8 KB | 60.5 KB | 104.8% | q90 | 86.2 | 0.975 | looks-identical | 1474 |
