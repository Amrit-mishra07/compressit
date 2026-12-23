//! Minimal zero-import C-ABI WebAssembly wrapper around `ssimulacra2` 0.5.1 (BSD-2-Clause).
//!
//! Pixel format: tightly packed RGBA8 sRGB (`width * height * 4` bytes, row-major).
//! Transparency: pixels are composited over opaque white (`#FFFFFF`) in linear light before scoring.
//! Opaque pixels (`alpha == 255`) bypass compositing with exact sRGB-to-linear conversion.
//!
//! Error reporting: invalid arguments or errors return `NaN` and record a non-zero code readable
//! via `ssimulacra2_last_error()` (0 = OK, 1 = null pointer, 2 = dims < 8x8, 3 = overflow / >48 MP,
//! 4 = ssimulacra2 computation error).

use core::ptr;
use core::slice;
use core::sync::atomic::{AtomicU32, Ordering};
use std::alloc::{self as std_alloc, Layout};

use ssimulacra2::{compute_frame_ssimulacra2, LinearRgb};

const MAX_PIXELS: usize = 48_000_000;
const MIN_DIM: usize = 8;

const ERR_OK: u32 = 0;
const ERR_NULL_PTR: u32 = 1;
const ERR_INVALID_DIMS: u32 = 2;
const ERR_OVERFLOW: u32 = 3;
const ERR_COMPUTE: u32 = 4;

static LAST_ERROR: AtomicU32 = AtomicU32::new(ERR_OK);

/// Allocates `len` bytes aligned to 1 byte in wasm linear memory.
/// Returns a dangling non-null pointer when `len == 0`, or null on overflow / OOM.
#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    if len == 0 {
        return ptr::NonNull::<u8>::dangling().as_ptr();
    }
    if len > isize::MAX as usize {
        return ptr::null_mut();
    }
    let Ok(layout) = Layout::from_size_align(len, 1) else {
        return ptr::null_mut();
    };
    // SAFETY: `layout` has non-zero size (checked above) and alignment 1.
    unsafe { std_alloc::alloc(layout) }
}

/// Frees a buffer previously returned by `alloc(len)` with the exact same `len`.
/// Safely no-ops when `ptr` is null or `len == 0`.
#[no_mangle]
pub extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 || len > isize::MAX as usize {
        return;
    }
    let Ok(layout) = Layout::from_size_align(len, 1) else {
        return;
    };
    // SAFETY: Caller must pass a pointer returned by `alloc(len)` with matching `len`.
    unsafe { std_alloc::dealloc(ptr, layout) };
}

/// Returns the error code from the most recent `ssimulacra2_score` call.
#[no_mangle]
pub extern "C" fn ssimulacra2_last_error() -> u32 {
    LAST_ERROR.load(Ordering::Relaxed)
}

#[inline]
fn build_srgb_to_linear_lut() -> [f32; 256] {
    // Match yuvxyb 0.4.2 TransferCharacteristic::SRGB constants verbatim.
    const SRGB_ALPHA: f32 = 1.055_010_7;
    const SRGB_BETA: f32 = 0.003_041_282_5;
    const LINEAR_THRESHOLD: f32 = 12.92 * SRGB_BETA;
    let mut lut = [0.0f32; 256];
    let mut i = 0usize;
    while i < 256 {
        let s = i as f32 / 255.0;
        lut[i] = if s < LINEAR_THRESHOLD {
            s / 12.92
        } else {
            ((s + (SRGB_ALPHA - 1.0)) / SRGB_ALPHA).powf(2.4)
        };
        i += 1;
    }
    lut
}

#[inline]
fn rgba_to_linear_rgb(rgba: &[u8], width: usize, height: usize, lut: &[f32; 256]) -> Option<LinearRgb> {
    let pixel_count = width.checked_mul(height)?;
    let mut data = Vec::with_capacity(pixel_count);
    for px in rgba.chunks_exact(4) {
        let a = px[3];
        if a == 255 {
            data.push([lut[px[0] as usize], lut[px[1] as usize], lut[px[2] as usize]]);
        } else {
            let alpha = a as f32 / 255.0;
            let inv = 1.0 - alpha;
            data.push([
                lut[px[0] as usize].mul_add(alpha, inv),
                lut[px[1] as usize].mul_add(alpha, inv),
                lut[px[2] as usize].mul_add(alpha, inv),
            ]);
        }
    }
    LinearRgb::new(data, width, height).ok()
}

/// Computes the SSIMULACRA2 score between two tightly packed RGBA8 sRGB buffers of size
/// `width * height * 4` bytes. Returns `NaN` on invalid inputs or computation errors.
#[no_mangle]
pub extern "C" fn ssimulacra2_score(
    ref_ptr: *const u8,
    dist_ptr: *const u8,
    width: usize,
    height: usize,
) -> f64 {
    if ref_ptr.is_null() || dist_ptr.is_null() {
        LAST_ERROR.store(ERR_NULL_PTR, Ordering::Relaxed);
        return f64::NAN;
    }
    if width < MIN_DIM || height < MIN_DIM {
        LAST_ERROR.store(ERR_INVALID_DIMS, Ordering::Relaxed);
        return f64::NAN;
    }
    let Some(pixel_count) = width.checked_mul(height) else {
        LAST_ERROR.store(ERR_OVERFLOW, Ordering::Relaxed);
        return f64::NAN;
    };
    if pixel_count > MAX_PIXELS {
        LAST_ERROR.store(ERR_OVERFLOW, Ordering::Relaxed);
        return f64::NAN;
    }
    let Some(byte_len) = pixel_count.checked_mul(4) else {
        LAST_ERROR.store(ERR_OVERFLOW, Ordering::Relaxed);
        return f64::NAN;
    };
    if byte_len > isize::MAX as usize {
        LAST_ERROR.store(ERR_OVERFLOW, Ordering::Relaxed);
        return f64::NAN;
    }

    // SAFETY: Caller guarantees `ref_ptr` and `dist_ptr` point to valid readable buffers of
    // at least `byte_len` bytes in wasm linear memory (allocated via `alloc`).
    let (ref_rgba, dist_rgba) = unsafe {
        (
            slice::from_raw_parts(ref_ptr, byte_len),
            slice::from_raw_parts(dist_ptr, byte_len),
        )
    };

    let lut = build_srgb_to_linear_lut();
    let (Some(ref_lin), Some(dist_lin)) = (
        rgba_to_linear_rgb(ref_rgba, width, height, &lut),
        rgba_to_linear_rgb(dist_rgba, width, height, &lut),
    ) else {
        LAST_ERROR.store(ERR_COMPUTE, Ordering::Relaxed);
        return f64::NAN;
    };

    match compute_frame_ssimulacra2(ref_lin, dist_lin) {
        Ok(score) => {
            LAST_ERROR.store(ERR_OK, Ordering::Relaxed);
            score
        }
        Err(_) => {
            LAST_ERROR.store(ERR_COMPUTE, Ordering::Relaxed);
            f64::NAN
        }
    }
}
