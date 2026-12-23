//! Minimal zero-import C-ABI WebAssembly wrapper around `quantette` 0.6.0 (MIT OR Apache-2.0).
//!
//! Quantization: single-threaded deterministic OKLab MacQueen k-means (`seed = 0`), seeded by
//! `WuU8x3` with a `64x64x64` sRGB histogram (`BinnerU8x3<64, 64, 64>`) on deduplicated pixels,
//! with an exact lossless fast-path when unique colors fit within `max_colors`, and optional
//! Floyd–Steinberg error diffusion in OKLab space.
//!
//! Why `WuU8x3<64, 64, 64>` instead of `Pipeline::new()`?
//! `Pipeline` hardcodes `BinnerF32x3<32, 16, 16>` in OKLab space (8,192 bins across the full
//! gamut bounding box), and `Wu::variance` returns `0.0` for `1x1x1` bins — capping palettes at
//! ~59–101 colors on low-chroma scans and flat graphics. `BinnerU8x3<64, 64, 64>` allocates
//! 262,144 bins covering 100% of the sRGB cube (8 MB histogram below 16.8 MP, 10 MB above).
//! Note: strictly neutral `R == G == B` images still have at most 64 occupied diagonal bins
//! (exact fast-path preserves all `<= 256` shades when `max_colors == 256`).
//!
//! Alpha handling (`quantette` 0.6.0 has no 4-channel RGBA/alpha support):
//! - Fully opaque images (`a >= 128` for every pixel): all `max_colors` slots are opaque `[r,g,b,255]`.
//! - Fully transparent images (`a < 128` for every pixel): returns 1 color `[0,0,0,0]` with all indices `0`.
//! - Mixed images with `max_colors >= 2`: slot `0` is reserved for transparent `[0,0,0,0]` (`a < 128`),
//!   and up to `max_colors - 1` opaque colors are fitted from pixels with `a >= 128` only.
//!   Callers needing semi-transparent alpha preservation should route partial-alpha PNGs to `upng-js`.
//! - Mixed images with `max_colors == 1`: composites onto `#FFFFFF` and returns 1 opaque color.
//!
//! Error reporting: returns `0` on failure and records a code readable via `quantette_last_error()`
//! (0 = OK, 1 = null pointer, 2 = invalid dims/max_colors, 3 = overflow / >48 MP, 4 = quantize error).

use core::ptr;
use core::slice;
use core::sync::atomic::{AtomicU32, Ordering};
use std::alloc::{self as std_alloc, Layout};

use quantette::color_map::{IndexedColorMap, NearestNeighborColorMap};
use quantette::color_space::{oklab_to_srgb8, srgb8_to_oklab};
use quantette::dedup::dedup_image_u8_3_counts;
use quantette::deps::palette::{Oklab, Srgb};
use quantette::dither::FloydSteinberg;
use quantette::kmeans::{Kmeans, KmeansOptions};
use quantette::wu::{BinnerU8x3, WuU8x3};
use quantette::{ImageRef, IndexedImageCounts, PaletteBuf, PaletteSize};

const MAX_PIXELS: usize = 48_000_000;
const ALPHA_THRESHOLD: u8 = 128;
const KMEANS_SEED: u64 = 0;

type WuBinner = BinnerU8x3<64, 64, 64>;

const ERR_OK: u32 = 0;
const ERR_NULL_PTR: u32 = 1;
const ERR_INVALID_ARGS: u32 = 2;
const ERR_OVERFLOW: u32 = 3;
const ERR_QUANTIZE: u32 = 4;

static LAST_ERROR: AtomicU32 = AtomicU32::new(ERR_OK);

/// Allocates `len` bytes aligned to 1 byte in wasm linear memory.
/// Returns a dangling non-null pointer when `len == 0`, or null on overflow / OOM.
#[unsafe(no_mangle)]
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
#[unsafe(no_mangle)]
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

/// Returns the error code from the most recent `quantize_rgba` call.
#[unsafe(no_mangle)]
pub extern "C" fn quantette_last_error() -> u32 {
    LAST_ERROR.load(Ordering::Relaxed)
}

#[inline]
fn build_ditherer(dither: f32) -> Option<FloydSteinberg> {
    if dither.is_finite() && dither > 0.0 {
        FloydSteinberg::with_error_diffusion(dither.min(1.0))
    } else {
        None
    }
}

#[inline]
fn composite_white_u8(c: u8, a: u8) -> u8 {
    let cf = c as u32;
    let af = a as u32;
    ((cf * af + 255 * (255 - af) + 127) / 255) as u8
}

#[inline]
fn write_opaque_palette(out: &mut [u8], palette: &[Srgb<u8>]) {
    for (i, c) in palette.iter().enumerate() {
        let base = i * 4;
        out[base] = c.red;
        out[base + 1] = c.green;
        out[base + 2] = c.blue;
        out[base + 3] = 255;
    }
}

/// Fits an OKLab palette (up to `max_colors`) from deduplicated sRGB pixel counts using
/// `WuU8x3<64, 64, 64>` initialization refined by deterministic OKLab MacQueen k-means.
///
/// Returns `(deduped_oklab, final_oklab_palette)` when `unique_colors > max_colors`.
fn fit_oklab_palette_from_dedup(
    deduped_srgb: IndexedImageCounts<Srgb<u8>, u32>,
    palette_size: PaletteSize,
    kmeans: KmeansOptions,
) -> Option<(IndexedImageCounts<Oklab, u32>, PaletteBuf<Oklab>)> {
    let wu = WuU8x3::run_indexed_image_counts(&deduped_srgb, WuBinner::new())?;
    let srgb_centroids = wu.palette(palette_size);
    if srgb_centroids.is_empty() {
        return None;
    }
    let centroids_ok = PaletteBuf::from_mapping(&srgb_centroids, srgb8_to_oklab);
    let deduped_ok = deduped_srgb.map(|p| srgb8_to_oklab(&p));
    let final_ok = Kmeans::run_indexed_image(deduped_ok.as_ref(), centroids_ok, kmeans).into_palette();
    if final_ok.is_empty() {
        return None;
    }
    Some((deduped_ok, final_ok))
}

/// Quantizes a slice of opaque sRGB pixels (treated as `width x height`) without dithering,
/// or using exact lossless palette mapping if unique colors fit within `palette_size`.
fn quantize_srgb_exact_or_undithered(
    deduped_srgb: IndexedImageCounts<Srgb<u8>, u32>,
    palette_size: PaletteSize,
    kmeans: KmeansOptions,
    max_allowed_colors: usize,
) -> Option<(Vec<Srgb<u8>>, Vec<u8>)> {
    let max_k = palette_size.as_usize();
    if deduped_srgb.palette().len() <= max_k {
        let (indexed, _) = deduped_srgb.into_parts();
        let (palette, indices) = indexed.into_parts();
        if palette.is_empty() || palette.len() > max_allowed_colors {
            return None;
        }
        let mapped_indices: Vec<u8> = indices.into_iter().map(|i| i as u8).collect();
        return Some((palette, mapped_indices));
    }
    let (deduped_ok, final_ok) = fit_oklab_palette_from_dedup(deduped_srgb, palette_size, kmeans)?;
    let srgb_pal = oklab_to_srgb8(final_ok.as_slice());
    if srgb_pal.is_empty() || srgb_pal.len() > max_allowed_colors {
        return None;
    }
    let cmap = NearestNeighborColorMap::new(final_ok);
    let uniq_mapped = cmap.map_to_indices(deduped_ok.palette());
    let mapped_indices: Vec<u8> = deduped_ok
        .indices()
        .iter()
        .map(|&ui| uniq_mapped[ui as usize])
        .collect();
    Some((srgb_pal, mapped_indices))
}

/// Quantizes a tightly packed RGBA8 sRGB buffer (`width * height * 4` bytes) using OKLab k-means.
///
/// - `max_colors`: must be in `1..=256`.
/// - `dither`: `<= 0` (or non-finite) disables dithering; `(0, 1]` sets Floyd–Steinberg diffusion
///   strength (values `> 1` clamp to `1.0`).
/// - `out_palette_ptr`: caller-allocated buffer of at least `256 * 4` (1024) bytes; receives
///   `color_count * 4` RGBA bytes.
/// - `out_indices_ptr`: caller-allocated buffer of at least `width * height` bytes; receives
///   palette indices in `0..color_count`.
///
/// Returns actual `color_count` in `1..=max_colors`, or `0` on error.
#[unsafe(no_mangle)]
pub extern "C" fn quantize_rgba(
    rgba_ptr: *const u8,
    width: usize,
    height: usize,
    max_colors: u32,
    dither: f32,
    out_palette_ptr: *mut u8,
    out_indices_ptr: *mut u8,
) -> u32 {
    if rgba_ptr.is_null() || out_palette_ptr.is_null() || out_indices_ptr.is_null() {
        LAST_ERROR.store(ERR_NULL_PTR, Ordering::Relaxed);
        return 0;
    }
    if width == 0
        || height == 0
        || width > u32::MAX as usize
        || height > u32::MAX as usize
        || max_colors == 0
        || max_colors > 256
    {
        LAST_ERROR.store(ERR_INVALID_ARGS, Ordering::Relaxed);
        return 0;
    }
    let Some(pixel_count) = width.checked_mul(height) else {
        LAST_ERROR.store(ERR_OVERFLOW, Ordering::Relaxed);
        return 0;
    };
    if pixel_count > MAX_PIXELS || pixel_count > u32::MAX as usize {
        LAST_ERROR.store(ERR_OVERFLOW, Ordering::Relaxed);
        return 0;
    }
    let Some(rgba_len) = pixel_count.checked_mul(4) else {
        LAST_ERROR.store(ERR_OVERFLOW, Ordering::Relaxed);
        return 0;
    };
    if rgba_len > isize::MAX as usize {
        LAST_ERROR.store(ERR_OVERFLOW, Ordering::Relaxed);
        return 0;
    }

    // SAFETY: Caller guarantees valid non-overlapping buffers matching the ABI contract:
    // `rgba_ptr` has `width * height * 4` bytes, `out_palette_ptr` has `256 * 4` bytes,
    // `out_indices_ptr` has `width * height` bytes.
    let (rgba, out_palette, out_indices) = unsafe {
        (
            slice::from_raw_parts(rgba_ptr, rgba_len),
            slice::from_raw_parts_mut(out_palette_ptr, 256 * 4),
            slice::from_raw_parts_mut(out_indices_ptr, pixel_count),
        )
    };

    let ditherer = build_ditherer(dither);
    let mut transparent_count = 0usize;
    for px in rgba.chunks_exact(4) {
        if px[3] < ALPHA_THRESHOLD {
            transparent_count += 1;
        }
    }

    let kmeans = KmeansOptions::new().seed(KMEANS_SEED);

    // Case 1: Fully opaque image.
    if transparent_count == 0 {
        let Some(palette_size) = PaletteSize::try_from_u16(max_colors as u16) else {
            LAST_ERROR.store(ERR_INVALID_ARGS, Ordering::Relaxed);
            return 0;
        };
        let mut rgb = Vec::with_capacity(pixel_count);
        for px in rgba.chunks_exact(4) {
            rgb.push(Srgb::new(px[0], px[1], px[2]));
        }
        let Ok(img_ref) = ImageRef::new(width as u32, height as u32, &rgb) else {
            LAST_ERROR.store(ERR_QUANTIZE, Ordering::Relaxed);
            return 0;
        };
        let deduped_srgb = dedup_image_u8_3_counts(img_ref);
        // Exact fast-path applies even with dithering (every pixel has zero quantization error).
        if ditherer.is_none() || deduped_srgb.palette().len() <= palette_size.as_usize() {
            let Some((palette, indices)) =
                quantize_srgb_exact_or_undithered(deduped_srgb, palette_size, kmeans, 256)
            else {
                LAST_ERROR.store(ERR_QUANTIZE, Ordering::Relaxed);
                return 0;
            };
            if indices.len() != pixel_count {
                LAST_ERROR.store(ERR_QUANTIZE, Ordering::Relaxed);
                return 0;
            }
            write_opaque_palette(out_palette, &palette);
            out_indices.copy_from_slice(&indices);
            LAST_ERROR.store(ERR_OK, Ordering::Relaxed);
            return palette.len() as u32;
        }

        let Some((_deduped_ok, final_ok)) =
            fit_oklab_palette_from_dedup(deduped_srgb, palette_size, kmeans)
        else {
            LAST_ERROR.store(ERR_QUANTIZE, Ordering::Relaxed);
            return 0;
        };
        let oklab_pixels = srgb8_to_oklab(&rgb);
        let Ok(oklab_img) = ImageRef::new(width as u32, height as u32, &oklab_pixels) else {
            LAST_ERROR.store(ERR_QUANTIZE, Ordering::Relaxed);
            return 0;
        };
        let Some(d) = ditherer else {
            LAST_ERROR.store(ERR_QUANTIZE, Ordering::Relaxed);
            return 0;
        };
        let (pal_ok, indices) = d
            .dither_image_to_indexed(oklab_img, NearestNeighborColorMap::new(final_ok))
            .into_parts();
        let palette = oklab_to_srgb8(&pal_ok);
        if palette.is_empty() || palette.len() > 256 || indices.len() != pixel_count {
            LAST_ERROR.store(ERR_QUANTIZE, Ordering::Relaxed);
            return 0;
        }
        write_opaque_palette(out_palette, &palette);
        out_indices.copy_from_slice(&indices);
        LAST_ERROR.store(ERR_OK, Ordering::Relaxed);
        return palette.len() as u32;
    }

    // Case 2: Fully transparent image.
    if transparent_count == pixel_count {
        out_palette[0] = 0;
        out_palette[1] = 0;
        out_palette[2] = 0;
        out_palette[3] = 0;
        out_indices.fill(0);
        LAST_ERROR.store(ERR_OK, Ordering::Relaxed);
        return 1;
    }

    // Case 3a: Mixed image with single-color budget — composite onto white.
    if max_colors == 1 {
        let mut rgb = Vec::with_capacity(pixel_count);
        for px in rgba.chunks_exact(4) {
            rgb.push(Srgb::new(
                composite_white_u8(px[0], px[3]),
                composite_white_u8(px[1], px[3]),
                composite_white_u8(px[2], px[3]),
            ));
        }
        let Ok(img_ref) = ImageRef::new(width as u32, height as u32, &rgb) else {
            LAST_ERROR.store(ERR_QUANTIZE, Ordering::Relaxed);
            return 0;
        };
        let deduped_srgb = dedup_image_u8_3_counts(img_ref);
        let Some((palette, _)) =
            quantize_srgb_exact_or_undithered(deduped_srgb, PaletteSize::MIN, kmeans, 1)
        else {
            LAST_ERROR.store(ERR_QUANTIZE, Ordering::Relaxed);
            return 0;
        };
        write_opaque_palette(out_palette, core::slice::from_ref(&palette[0]));
        out_indices.fill(0);
        LAST_ERROR.store(ERR_OK, Ordering::Relaxed);
        return 1;
    }

    // Case 3b: Mixed image with max_colors >= 2 — reserve slot 0 for transparent [0,0,0,0].
    let Some(opaque_size) = PaletteSize::try_from_u16((max_colors - 1) as u16) else {
        LAST_ERROR.store(ERR_INVALID_ARGS, Ordering::Relaxed);
        return 0;
    };
    let opaque_count = pixel_count - transparent_count;
    let mut opaque_rgb = Vec::with_capacity(opaque_count);
    for px in rgba.chunks_exact(4) {
        if px[3] >= ALPHA_THRESHOLD {
            opaque_rgb.push(Srgb::new(px[0], px[1], px[2]));
        }
    }

    out_palette[0] = 0;
    out_palette[1] = 0;
    out_palette[2] = 0;
    out_palette[3] = 0;

    let Ok(opaque_ref) = ImageRef::new(opaque_count as u32, 1, &opaque_rgb) else {
        LAST_ERROR.store(ERR_QUANTIZE, Ordering::Relaxed);
        return 0;
    };
    let deduped_srgb = dedup_image_u8_3_counts(opaque_ref);

    if ditherer.is_none() || deduped_srgb.palette().len() <= opaque_size.as_usize() {
        let Some((palette, opaque_indices)) =
            quantize_srgb_exact_or_undithered(deduped_srgb, opaque_size, kmeans, 255)
        else {
            LAST_ERROR.store(ERR_QUANTIZE, Ordering::Relaxed);
            return 0;
        };
        if opaque_indices.len() != opaque_count {
            LAST_ERROR.store(ERR_QUANTIZE, Ordering::Relaxed);
            return 0;
        }
        write_opaque_palette(&mut out_palette[4..], &palette);
        let mut oi = 0usize;
        for (i, px) in rgba.chunks_exact(4).enumerate() {
            if px[3] < ALPHA_THRESHOLD {
                out_indices[i] = 0;
            } else {
                out_indices[i] = opaque_indices[oi] + 1;
                oi += 1;
            }
        }
        LAST_ERROR.store(ERR_OK, Ordering::Relaxed);
        return (palette.len() + 1) as u32;
    }

    // Dithered mixed image: fit opaque palette from opaque pixels only, fill transparent pixels
    // with the opaque palette mean color while dithering, then overwrite transparent indices to 0.
    let Some((_deduped_ok, final_ok)) =
        fit_oklab_palette_from_dedup(deduped_srgb, opaque_size, kmeans)
    else {
        LAST_ERROR.store(ERR_QUANTIZE, Ordering::Relaxed);
        return 0;
    };
    let palette = oklab_to_srgb8(final_ok.as_slice());
    if palette.is_empty() || palette.len() > 255 {
        LAST_ERROR.store(ERR_QUANTIZE, Ordering::Relaxed);
        return 0;
    }
    let fill = {
        let mut r_sum = 0u64;
        let mut g_sum = 0u64;
        let mut b_sum = 0u64;
        for c in palette.iter() {
            r_sum += c.red as u64;
            g_sum += c.green as u64;
            b_sum += c.blue as u64;
        }
        let n = palette.len() as u64;
        Srgb::new((r_sum / n) as u8, (g_sum / n) as u8, (b_sum / n) as u8)
    };
    let mut full_rgb = Vec::with_capacity(pixel_count);
    for px in rgba.chunks_exact(4) {
        if px[3] < ALPHA_THRESHOLD {
            full_rgb.push(fill);
        } else {
            full_rgb.push(Srgb::new(px[0], px[1], px[2]));
        }
    }
    let oklab_pixels = srgb8_to_oklab(&full_rgb);
    let Ok(img_ref) = ImageRef::new(width as u32, height as u32, &oklab_pixels) else {
        LAST_ERROR.store(ERR_QUANTIZE, Ordering::Relaxed);
        return 0;
    };
    let Some(d) = ditherer else {
        LAST_ERROR.store(ERR_QUANTIZE, Ordering::Relaxed);
        return 0;
    };
    let (out_pal_ok, full_indices) = d
        .dither_image_to_indexed(img_ref, NearestNeighborColorMap::new(final_ok))
        .into_parts();
    let out_pal = oklab_to_srgb8(&out_pal_ok);
    if out_pal.is_empty() || out_pal.len() > 255 || full_indices.len() != pixel_count {
        LAST_ERROR.store(ERR_QUANTIZE, Ordering::Relaxed);
        return 0;
    }
    write_opaque_palette(&mut out_palette[4..], &out_pal);
    for (i, px) in rgba.chunks_exact(4).enumerate() {
        out_indices[i] = if px[3] < ALPHA_THRESHOLD {
            0
        } else {
            full_indices[i] + 1
        };
    }
    LAST_ERROR.store(ERR_OK, Ordering::Relaxed);
    (out_pal.len() + 1) as u32
}
