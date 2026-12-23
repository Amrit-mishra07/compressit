# Third-Party Notices

`compressit` is licensed under the GNU Affero General Public License v3.0 only (`AGPL-3.0-only`). See [LICENSE](./LICENSE).

All pinned npm dependency versions and built local WebAssembly Rust crates used by Stage 1 and Stage 2 are listed below, with licences verified against `node_modules/<pkg>/package.json`, `package-lock.json`, `node_modules/*/LICENSE*`, `wasm/*/Cargo.toml`, `wasm/*/Cargo.lock`, `wasm/*/vendor/`, and the local Cargo registry index.

## Runtime Dependencies (npm)

| Package | Version | Licence | Notes |
| --- | --- | --- | --- |
| `react` | `19.3.1` | MIT | UI runtime |
| `react-dom` | `19.3.1` | MIT | DOM renderer |
| `react-router` | `8.5.3` | MIT | Client-side routing (`/image`, `/pdf`) |
| `lucide-react` | `1.89.0` | ISC | UI icons |
| `fflate` | `0.8.4` | MIT | Client-side ZIP archive builder (store mode) and zlib decompression |
| `@jsquash/jpeg` | `1.6.0` | Apache-2.0 | Bundles `mozjpeg` WebAssembly codec (`mozjpeg_dec.wasm` / `mozjpeg_enc.wasm`) |
| `@jsquash/webp` | `1.5.0` | Apache-2.0 | Bundles `libwebp` WebAssembly codec (`webp_dec.wasm` / `webp_enc_simd.wasm`) |
| `@jsquash/oxipng` | `2.3.0` | Apache-2.0 | Bundles `oxipng` WebAssembly codec (`squoosh_oxipng_bg.wasm`) |
| `@jsquash/resize` | `2.1.1` | Apache-2.0 | Bundles Rust image resize WebAssembly codec (`squoosh_resize_bg.wasm`) |
| `heic-to` | `1.6.7` | LGPL-3.0 | Bundles `libheif` `1.23.7` (LGPL-3.0); isolated CSP-safe `heic-to/csp` entry point used on the main thread |
| `jpeg-js` | `0.4.4` | BSD-3-Clause | Lazy pure-JS fallback decoder for 4-channel CMYK / YCCK JPEGs |
| `upng-js` | `2.1.0` | MIT | PNG decoding and palette quantization (transitive dependency: `pako` `1.0.11`, `MIT AND Zlib`) |
| `@fontsource-variable/anek-latin` | `5.3.1` | OFL-1.1 | Self-hosted Anek Latin variable font |
| `@fontsource-variable/anek-devanagari` | `5.3.1` | OFL-1.1 | Self-hosted Anek Devanagari variable font |
| `@cantoo/pdf-lib` | `2.11.1` | MIT | Stage 2 PDF parser/writer (`https://github.com/cantoo-scribe/pdf-lib`). Transitive deps: `culori` `4.0.2` (`MIT`), `node-html-better-parser` `1.5.9` (`MIT`), `html-entities` `2.6.1` (`MIT`, peer satisfied via `node-html-better-parser`), `tslib` `2.9.1` (`0BSD`), `fflate` `0.8.4` (`MIT`, listed above) |
| `pdfjs-dist` | `6.5.438` | Apache-2.0 | Stage 2 PDF renderer & text/form/signature inspector (`https://github.com/mozilla/pdf.js`). Self-hosted assets copied to `public/pdfjs/`: `cmaps/`, `standard_fonts/` (incl. `LICENSE_FOXIT`, `LICENSE_LIBERATION`), `iccs/` (`CGATS001Compat-v2-micro.icc`, `CC0-1.0`), and `wasm/` (`jbig2.wasm` BSD-3-Clause / Apache-2.0, `openjpeg.wasm` BSD-2-Clause, `qcms_bg.wasm` MIT; `quickjs-eval.*` and `*_nowasm_fallback.js` excluded and not shipped) |
| `@okathira/ghostpdl-wasm` | `1.1.0` | AGPL-3.0-or-later | Stage 2 Ghostscript `10.06.0` WebAssembly build (`https://github.com/okathira/ghostpdl-wasm`; upstream Ghostscript: `https://github.com/ArtifexSoftware/ghostpdl`). Self-hosted under `public/wasm/gs/` (`gs.js`, `gs.wasm`, lazy-loaded only when needed). Transitive dep: `@types/emscripten` `1.41.6` (`MIT`) |

## Local WebAssembly Modules (Rust)

Both standalone, zero-import `wasm32-unknown-unknown` modules are built from source under `wasm/` and shipped under `public/wasm/`. See [wasm/README.md](./wasm/README.md) for build instructions and ABI details.

### 1. `ssimulacra2-wasm` (`0.1.0`, local, `BSD-2-Clause`) -> `public/wasm/ssimulacra2.wasm` (44,673 bytes)

Built from [wasm/ssimulacra2-wasm/Cargo.toml](./wasm/ssimulacra2-wasm/Cargo.toml) and [wasm/ssimulacra2-wasm/Cargo.lock](./wasm/ssimulacra2-wasm/Cargo.lock).

**Direct & key transitive crates:**

| Crate | Version | Licence | Notes |
| --- | --- | --- | --- |
| `ssimulacra2` | `0.5.1` | BSD-2-Clause | Perceptual image quality metric (`default-features = false`) |
| `yuvxyb` | `0.4.2` | MIT | Color conversion (`YUV`/`XYB`) used by `ssimulacra2` |
| `yuvxyb-math` | `0.1.1` | MIT | Math helpers for `yuvxyb` |
| `v_frame` | `0.3.9` | BSD-2-Clause | Vendored at [wasm/ssimulacra2-wasm/vendor/v_frame](./wasm/ssimulacra2-wasm/vendor/v_frame) and patched to remove unused `wasm-bindgen` attribute (see [PATCH.md](./wasm/ssimulacra2-wasm/vendor/v_frame/PATCH.md)) |

**All remaining locked crates (`wasm/ssimulacra2-wasm/Cargo.lock`):**

| Crate | Version | Licence | Role |
| --- | --- | --- | --- |
| `aligned-vec` | `0.6.4` | MIT | Runtime transitive dependency |
| `av-data` | `0.4.4` | MIT | Runtime transitive dependency |
| `byte-slice-cast` | `1.2.3` | MIT | Runtime transitive dependency |
| `bytes` | `1.12.2` | MIT | Runtime transitive dependency |
| `equator` | `0.4.2` | MIT | Runtime transitive dependency |
| `equator-macro` | `0.4.2` | MIT | Proc-macro transitive dependency |
| `log` | `0.4.35` | MIT OR Apache-2.0 | Runtime transitive dependency |
| `num-bigint` | `0.4.8` | MIT OR Apache-2.0 | Runtime transitive dependency |
| `num-derive` | `0.4.2` | MIT OR Apache-2.0 | Proc-macro transitive dependency |
| `num-integer` | `0.1.47` | MIT OR Apache-2.0 | Runtime transitive dependency |
| `num-rational` | `0.4.2` | MIT OR Apache-2.0 | Runtime transitive dependency |
| `num-traits` | `0.2.19` | MIT OR Apache-2.0 | Runtime transitive dependency |
| `thiserror` | `2.0.21` | MIT OR Apache-2.0 | Runtime transitive dependency |
| `thiserror-impl` | `2.0.21` | MIT OR Apache-2.0 | Proc-macro transitive dependency |
| `autocfg` | `1.5.2` | Apache-2.0 OR MIT | Build script dependency |
| `proc-macro2` | `1.0.107` | MIT OR Apache-2.0 | Proc-macro build dependency |
| `quote` | `1.0.47` | MIT OR Apache-2.0 | Proc-macro build dependency |
| `syn` | `2.0.119`, `3.0.10` | MIT OR Apache-2.0 | Proc-macro build dependency |
| `unicode-ident` | `1.0.27` | (MIT OR Apache-2.0) AND Unicode-3.0 | Proc-macro build dependency |

### 2. `quantette-wasm` (`0.1.0`, local, `MIT OR Apache-2.0`) -> `public/wasm/quantette.wasm` (78,114 bytes)

Built from [wasm/quantette-wasm/Cargo.toml](./wasm/quantette-wasm/Cargo.toml) and [wasm/quantette-wasm/Cargo.lock](./wasm/quantette-wasm/Cargo.lock).

**Direct crate:**

| Crate | Version | Licence | Notes |
| --- | --- | --- | --- |
| `quantette` | `0.6.0` | MIT OR Apache-2.0 | OKLab palette quantization (`default-features = false`, `features = ["kmeans"]`) |

**All remaining locked crates (`wasm/quantette-wasm/Cargo.lock`):**

| Crate | Version | Licence | Role |
| --- | --- | --- | --- |
| `bitvec` | `1.1.1` | MIT | Runtime transitive dependency |
| `by_address` | `1.2.1` | MIT OR Apache-2.0 | Proc-macro transitive dependency |
| `bytemuck` | `1.25.2` | Zlib OR Apache-2.0 OR MIT | Runtime transitive dependency |
| `bytemuck_derive` | `1.12.1` | Zlib OR Apache-2.0 OR MIT | Proc-macro transitive dependency |
| `funty` | `2.0.0` | MIT | Runtime transitive dependency |
| `libm` | `0.2.16` | MIT | Runtime transitive dependency |
| `num-traits` | `0.2.19` | MIT OR Apache-2.0 | Runtime transitive dependency |
| `ordered-float` | `5.5.1` | MIT | Runtime transitive dependency |
| `palette` | `0.7.7` | MIT OR Apache-2.0 | Runtime transitive dependency |
| `palette_derive` | `0.7.7` | MIT OR Apache-2.0 | Proc-macro transitive dependency |
| `palette_math` | `0.7.7` | MIT OR Apache-2.0 | Runtime transitive dependency |
| `radium` | `0.7.0` | MIT | Runtime transitive dependency |
| `rand` | `0.10.5` | MIT OR Apache-2.0 | Runtime transitive dependency |
| `rand_core` | `0.10.1` | MIT OR Apache-2.0 | Runtime transitive dependency |
| `rand_xoshiro` | `0.8.2` | MIT OR Apache-2.0 | Runtime transitive dependency |
| `ref-cast` | `1.0.27` | MIT OR Apache-2.0 | Runtime transitive dependency |
| `ref-cast-impl` | `1.0.27` | MIT OR Apache-2.0 | Proc-macro transitive dependency |
| `tap` | `1.0.1` | MIT | Runtime transitive dependency |
| `wide` | `1.8.0` | Zlib OR Apache-2.0 OR MIT | Runtime transitive dependency |
| `wyz` | `0.5.1` | MIT | Runtime transitive dependency |
| `autocfg` | `1.5.2` | Apache-2.0 OR MIT | Build script dependency |
| `proc-macro2` | `1.0.107` | MIT OR Apache-2.0 | Proc-macro build dependency |
| `quote` | `1.0.47` | MIT OR Apache-2.0 | Proc-macro build dependency |
| `syn` | `2.0.119`, `3.0.10` | MIT OR Apache-2.0 | Proc-macro build dependency |
| `unicode-ident` | `1.0.27` | (MIT OR Apache-2.0) AND Unicode-3.0 | Proc-macro build dependency |

## Development Dependencies (npm)

| Package | Version | Licence | Notes |
| --- | --- | --- | --- |
| `vite` | `8.4.2` | MIT | Build tool and dev server |
| `@vitejs/plugin-react` | `6.3.1` | MIT | React Fast Refresh and JSX transform |
| `typescript` | `7.0.2` | Apache-2.0 | Type checker |
| `@types/react` | `19.3.3` | MIT | React TypeScript definitions |
| `@types/react-dom` | `19.3.0` | MIT | React DOM TypeScript definitions |
| `@types/upng-js` | `2.1.5` | MIT | `upng-js` TypeScript definitions |
| `tailwindcss` | `4.3.5` | MIT | Utility CSS framework |
| `@tailwindcss/vite` | `4.3.5` | MIT | Tailwind CSS Vite plugin |
| `vitest` | `5.1.2` | MIT | Unit and integration test runner |
| `jsdom` | `31.0.1` | MIT | DOM test environment for Vitest |
| `@playwright/test` | `1.65.2` | Apache-2.0 | End-to-end browser test runner |
| `vite-plugin-pwa` | `2.0.0` | MIT | Stage 3 PWA `injectManifest` build plugin |
| `workbox-precaching` | `7.4.1` | MIT | Service worker app-shell precaching |
| `workbox-routing` | `7.4.1` | MIT | Service worker route matching |
| `workbox-strategies` | `7.4.1` | MIT | Service worker caching strategies (`CacheFirst`) |
| `workbox-core` | `7.4.1` | MIT | Service worker runtime core and plugin types |
| `workbox-expiration` | `7.4.1` | MIT | Service worker cache entry/age expiration and quota purging |
| `workbox-window` | `7.4.1` | MIT | Typed client registration wrapper (`useRegisterSW`) |
| `workbox-build` | `7.4.1` | MIT | Transitive build-time manifest injector via `vite-plugin-pwa` |

## LGPL-3.0 / AGPL-3.0 Compliance Notes

- `heic-to` (`1.6.7`) bundles `libheif` (`1.23.7`) under `LGPL-3.0`, which is compatible with `AGPL-3.0-only`.
- `@okathira/ghostpdl-wasm` (`1.1.0`, bundling Ghostscript `10.06.0`) is licensed under `AGPL-3.0-or-later`, which is compatible with `AGPL-3.0-only`. Corresponding source repositories: `https://github.com/okathira/ghostpdl-wasm` and `https://github.com/ArtifexSoftware/ghostpdl`.
- Full upstream licence texts for installed npm packages remain in `node_modules/<package>/` (and copied runtime asset licences remain alongside files in `public/pdfjs/`), and vendored `v_frame` source with patch notes resides in `wasm/ssimulacra2-wasm/vendor/v_frame/`.
- Update this file whenever any npm dependency, Rust crate, or Stage 2 dependency is added or updated.
