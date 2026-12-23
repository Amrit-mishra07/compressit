# Custom WebAssembly Modules (`compressit`)

Both crates compile directly to standalone, **zero-import** `wasm32-unknown-unknown` `cdylib` binaries using raw `extern "C"` ABIs (no `wasm-bindgen`, no JS glue, safe for `WebAssembly.instantiateStreaming(fetch('/wasm/<name>.wasm'), {})`).

## Build

```sh
cargo build --release --target wasm32-unknown-unknown --manifest-path wasm/ssimulacra2-wasm/Cargo.toml
cargo build --release --target wasm32-unknown-unknown --manifest-path wasm/quantette-wasm/Cargo.toml
cp wasm/ssimulacra2-wasm/target/wasm32-unknown-unknown/release/ssimulacra2_wasm.wasm public/wasm/ssimulacra2.wasm
cp wasm/quantette-wasm/target/wasm32-unknown-unknown/release/quantette_wasm.wasm public/wasm/quantette.wasm
chmod 644 public/wasm/*.wasm
```

## 1. `ssimulacra2.wasm` (`ssimulacra2 = "=0.5.1"`, `BSD-2-Clause`)

- **Imports:** none (`[]`).
- **Exports:** `memory`, `alloc`, `dealloc`, `ssimulacra2_score`, `ssimulacra2_last_error`.
- **ABI:**
  - `alloc(len: usize) -> *mut u8`: allocates `len` bytes (align 1); `len == 0` returns non-null dangling pointer; returns `0` on overflow/OOM.
  - `dealloc(ptr: *mut u8, len: usize)`: frees buffer allocated with the same `len`; no-ops on null or `len == 0`.
  - `ssimulacra2_score(ref_ptr: *const u8, dist_ptr: *const u8, width: usize, height: usize) -> f64`: tight row-major RGBA8 sRGB buffers (`width * height * 4` bytes). Opaque pixels (`a == 255`) convert directly with `yuvxyb` 0.4.2 sRGB constants; `a < 255` composites over `#FFFFFF` in linear light. Returns `NaN` on error.
  - `ssimulacra2_last_error() -> u32`: `0` OK, `1` null pointer, `2` dims `< 8x8`, `3` overflow / `> 48_000_000` pixels, `4` compute error.
- **Zero-import patch:** `vendor/v_frame` (BSD-2-Clause) removes the unused `#[wasm_bindgen]` attribute from `v_frame 0.3.9`'s `ChromaSampling` enum (see `ssimulacra2-wasm/vendor/v_frame/PATCH.md`).

## 2. `quantette.wasm` (`quantette = "=0.6.0"`, `MIT OR Apache-2.0`)

- **Imports:** none (`[]`).
- **Exports:** `memory`, `alloc`, `dealloc`, `quantize_rgba`, `quantette_last_error`.
- **ABI:**
  - `alloc(len: usize) -> *mut u8` / `dealloc(ptr: *mut u8, len: usize)`: same memory ownership rules as above.
  - `quantize_rgba(rgba_ptr: *const u8, width: usize, height: usize, max_colors: u32, dither: f32, out_palette_ptr: *mut u8, out_indices_ptr: *mut u8) -> u32`:
    - `rgba_ptr`: `width * height * 4` RGBA8 bytes.
    - `max_colors`: `1..=256` (otherwise returns `0`, err `2`).
    - `dither`: `<= 0` or non-finite disables dithering; `(0, 1]` sets Floyd–Steinberg diffusion strength (`> 1` clamps to `1.0`).
    - `out_palette_ptr`: caller-allocated buffer of at least `256 * 4 = 1024` bytes; writes `color_count * 4` RGBA bytes.
    - `out_indices_ptr`: caller-allocated buffer of at least `width * height` bytes; writes indices in `0..color_count`.
    - Single-threaded deterministic OKLab MacQueen k-means (`seed = 0`, initialized with Wu bipartitioning).
    - **Alpha handling:** if all pixels have `a >= 128`, all slots are opaque `[r, g, b, 255]`. If all pixels have `a < 128`, returns `1` with `[0, 0, 0, 0]`. For mixed images with `max_colors >= 2`, slot `0` is reserved as `[0, 0, 0, 0]` (`a < 128`) and opaque pixels (`a >= 128`) fit up to `max_colors - 1` colors. For mixed images with `max_colors == 1`, composites onto `#FFFFFF`.
    - Returns actual `color_count` in `1..=max_colors`, or `0` on error.
  - `quantette_last_error() -> u32`: `0` OK, `1` null pointer, `2` invalid dims/`max_colors`, `3` overflow / `> 48_000_000` pixels, `4` quantize error.
