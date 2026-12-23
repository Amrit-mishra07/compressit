# Local patch to `v_frame` 0.3.9 (BSD-2-Clause)

Upstream `v_frame` 0.3.9 unconditionally pulls in `wasm-bindgen` for `wasm32-unknown-unknown` solely to apply `#[wasm_bindgen]` to the `ChromaSampling` enum in `src/pixel.rs`, which is unused by `ssimulacra2` and emits `__wbindgen_*` imports that break standalone `WebAssembly.instantiateStreaming(fetch(...), {})`.

Changes from crates.io `v_frame-0.3.9`:
1. `Cargo.toml`: removed `[target.wasm32-unknown-unknown.dependencies.wasm-bindgen]` (and unused `[[bench]]` / dev-deps).
2. `src/pixel.rs`: removed `use wasm_bindgen::prelude::*;` and `#[cfg_attr(all(target_arch = "wasm32", target_os = "unknown"), wasm_bindgen)]`.

No algorithmic or runtime behavior is altered.
