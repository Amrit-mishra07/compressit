#!/usr/bin/env python3
"""Generate deterministic, 100% synthetic test corpus for compressit Stage 1.

Run with a Python environment that has Pillow + NumPy installed:
    ~/miniconda3/envs/ml_lab/bin/python scripts/generate-corpus.py

Outputs:
    tests/fixtures/generated/*   (gitignored generated binaries)
    tests/corpus/manifest.json   (committed metadata, zero PII)
"""

from __future__ import annotations

import hashlib
import io
import json
import math
import os
import shlex
import shutil
import struct
import sys
import tempfile
import types
import zlib
from pathlib import Path
from typing import Any

# Some stripped conda Python builds omit _posixsubprocess; PIL.JpegImagePlugin
# imports subprocess at module load time without using it for encode/decode.
try:
    import _posixsubprocess  # noqa: F401
except ModuleNotFoundError:
    sys.modules["_posixsubprocess"] = types.SimpleNamespace(fork_exec=None)

import numpy as np
from PIL import Image, ImageCms, ImageDraw, ImageFilter, ImageFont, ImageOps

SEED = 20261222
ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "tests" / "fixtures" / "generated"
MANIFEST_PATH = ROOT / "tests" / "corpus" / "manifest.json"

FONT_LATIN_REG = "/usr/share/fonts/noto/NotoSans-Regular.ttf"
FONT_LATIN_BOLD = "/usr/share/fonts/noto/NotoSans-Bold.ttf"
FONT_DEVA_REG = "/usr/share/fonts/noto/NotoSansDevanagari-Regular.ttf"
FONT_DEVA_BOLD = "/usr/share/fonts/noto/NotoSansDevanagari-Bold.ttf"


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def load_font(path: str, size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    if os.path.exists(path):
        return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def run_cmd(cmd: list[str], *, quiet: bool = False) -> int:
    cmdline = shlex.join(cmd)
    if quiet:
        cmdline += " >/dev/null 2>&1"
    rc = os.system(cmdline)
    exit_code = os.waitstatus_to_exitcode(rc) if hasattr(os, "waitstatus_to_exitcode") else (rc >> 8)
    if exit_code != 0 and not quiet:
        raise RuntimeError(f"Command failed (exit {exit_code}): {cmdline}")
    return exit_code


def png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def encode_s15fixed16(val: float) -> bytes:
    return struct.pack(">i", int(round(val * 65536.0)))


def make_display_p3_icc_bytes() -> bytes:
    """Build a valid ICC v2.4 RGB Matrix/TRC Display P3 profile (D50 PCS)."""
    # Display P3 primaries (xy) and D65 white point
    primaries = {
        "r": (0.680, 0.320),
        "g": (0.265, 0.690),
        "b": (0.150, 0.060),
    }
    w_d65 = (0.3127, 0.3290)

    def xy_to_xyz(xy: tuple[float, float]) -> np.ndarray:
        x, y = xy
        return np.array([x / y, 1.0, (1.0 - x - y) / y], dtype=np.float64)

    m_prim = np.column_stack([xy_to_xyz(primaries["r"]), xy_to_xyz(primaries["g"]), xy_to_xyz(primaries["b"])])
    w_d65_xyz = xy_to_xyz(w_d65)
    s = np.linalg.solve(m_prim, w_d65_xyz)
    m_d65 = m_prim * s[np.newaxis, :]

    # Bradford chromatic adaptation from D65 -> exact ICC specification PCS D50
    # (s15Fixed16Number: 0x0000F6D6, 0x00010000, 0x0000D32D)
    w_d50_xyz = np.array([0x0000F6D6 / 65536.0, 1.0, 0x0000D32D / 65536.0], dtype=np.float64)
    m_brad = np.array(
        [
            [0.8951, 0.2664, -0.1614],
            [-0.7502, 1.7135, 0.0367],
            [0.0389, -0.0685, 1.0296],
        ],
        dtype=np.float64,
    )
    m_brad_inv = np.linalg.inv(m_brad)
    cone_src = m_brad @ w_d65_xyz
    cone_dst = m_brad @ w_d50_xyz
    m_adapt = m_brad_inv @ np.diag(cone_dst / cone_src) @ m_brad
    m_d50 = m_adapt @ m_d65

    def make_xyz_tag(vec: np.ndarray) -> bytes:
        return b"XYZ " + b"\x00\x00\x00\x00" + b"".join(encode_s15fixed16(float(v)) for v in vec)

    def make_desc_tag(text: str) -> bytes:
        ascii_bytes = text.encode("ascii") + b"\x00"
        body = (
            struct.pack(">I", len(ascii_bytes))
            + ascii_bytes
            + struct.pack(">II", 0, 0)  # Unicode lang + count
            + struct.pack(">HB", 0, 0)  # ScriptCode code + count
            + (b"\x00" * 67)
        )
        return b"desc" + b"\x00\x00\x00\x00" + body

    def make_text_tag(text: str) -> bytes:
        return b"text" + b"\x00\x00\x00\x00" + text.encode("ascii") + b"\x00"

    # sRGB TRC sampled as a 256-entry LUT 'curv' tag (broad compatibility with v2/LCMS2)
    u = np.linspace(0.0, 1.0, 256, dtype=np.float64)
    lin = np.where(u <= 0.04045, u / 12.92, ((u + 0.055) / 1.055) ** 2.4)
    lut = np.clip(np.round(lin * 65535.0), 0, 65535).astype(">u2")
    trc_tag = b"curv" + b"\x00\x00\x00\x00" + struct.pack(">I", len(lut)) + lut.tobytes()

    tags: list[tuple[bytes, bytes]] = [
        (b"desc", make_desc_tag("Display P3")),
        (b"cprt", make_text_tag("CC0 Synthetic Display P3 Profile")),
        (b"wtpt", make_xyz_tag(w_d50_xyz)),
        (b"rXYZ", make_xyz_tag(m_d50[:, 0])),
        (b"gXYZ", make_xyz_tag(m_d50[:, 1])),
        (b"bXYZ", make_xyz_tag(m_d50[:, 2])),
        (b"rTRC", trc_tag),
        (b"gTRC", trc_tag),
        (b"bTRC", trc_tag),
    ]

    def pad4(b: bytes) -> bytes:
        rem = len(b) % 4
        return b if rem == 0 else b + (b"\x00" * (4 - rem))

    tag_table_size = 4 + 12 * len(tags)
    offset = 128 + tag_table_size
    table_entries = [struct.pack(">I", len(tags))]
    tag_payload = bytearray()
    for sig, raw in tags:
        table_entries.append(struct.pack(">4sII", sig, offset, len(raw)))
        padded = pad4(raw)
        tag_payload.extend(padded)
        offset += len(padded)

    total_size = 128 + tag_table_size + len(tag_payload)
    header = bytearray(128)
    struct.pack_into(">I", header, 0, total_size)
    header[4:8] = b"lcms"
    struct.pack_into(">I", header, 8, 0x02400000)  # ICC v2.4.0
    header[12:16] = b"mntr"
    header[16:20] = b"RGB "
    header[20:24] = b"XYZ "
    struct.pack_into(">HHHHHH", header, 24, 2026, 1, 1, 0, 0, 0)
    header[36:40] = b"acsp"
    header[40:44] = b"APPL"
    struct.pack_into(">I", header, 64, 0)  # Perceptual rendering intent
    header[68:80] = b"".join(encode_s15fixed16(float(v)) for v in w_d50_xyz)
    return bytes(header) + b"".join(table_entries) + bytes(tag_payload)


def build_exif_bytes(
    *,
    orientation: int = 1,
    make: str | None = None,
    model: str | None = None,
    datetime_str: str | None = None,
    artist: str | None = None,
    copyright_str: str | None = None,
    include_gps: bool = False,
) -> bytes:
    """Build standard EXIF APP1 payload using Pillow Exif class."""
    exif = Image.Exif()
    exif[0x0112] = orientation  # Orientation
    if make:
        exif[0x010F] = make
    if model:
        exif[0x0110] = model
    if datetime_str:
        exif[0x0132] = datetime_str
        # Put DateTimeOriginal (0x9003) into the Exif SubIFD (0x8769)
        exif_ifd = exif.get_ifd(0x8769)
        exif_ifd[0x9003] = datetime_str
        exif[0x8769] = exif_ifd
    if artist:
        exif[0x013B] = artist
    if copyright_str:
        exif[0x8298] = copyright_str
    if include_gps:
        # Synthetic coordinates (clearly non-personal sample)
        exif[0x8825] = {
            1: "N",
            2: (12.0, 20.0, 44.16),
            3: "E",
            4: (78.0, 54.0, 4.32),
            5: b"\x00",
            6: 123.5,
            18: "WGS-84",
        }
    return exif.tobytes()


def inject_jpeg_app_markers(jpeg_bytes: bytes, extra_markers: list[tuple[int, bytes]]) -> bytes:
    """Insert JPEG APP/COM markers right after SOI (0xFFD8) without altering scan data."""
    assert jpeg_bytes[:2] == b"\xff\xd8"
    out = bytearray(b"\xff\xd8")
    for marker_byte, payload in extra_markers:
        assert len(payload) + 2 <= 65535
        out.extend(bytes([0xFF, marker_byte]))
        out.extend(struct.pack(">H", len(payload) + 2))
        out.extend(payload)
    out.extend(jpeg_bytes[2:])
    return bytes(out)


def synthesize_photo_array(width: int, height: int, rng: np.random.Generator) -> np.ndarray:
    """Create a rich, fast, realistic synthetic photo (sky, architecture, foliage, skin/object patches)."""
    y = np.linspace(0.0, 1.0, height, dtype=np.float32)[:, np.newaxis]
    x = np.linspace(0.0, 1.0, width, dtype=np.float32)[np.newaxis, :]

    horizon = 0.56
    # Sky gradient: deep cerulean -> hazy pale horizon
    t_sky = np.clip(y / horizon, 0.0, 1.0)
    r = 45.0 + 175.0 * (t_sky ** 1.35)
    g = 102.0 + 128.0 * (t_sky ** 1.1)
    b = 200.0 + 44.0 * (t_sky ** 0.75)

    # Soft cloud wisps in upper sky (low-freq trigonometric interference)
    cloud = (
        np.sin(x * 13.0 + y * 5.0) * 0.5
        + np.cos(x * 23.0 - y * 11.0) * 0.3
        + np.sin((x + y) * 37.0) * 0.2
    )
    cloud_mask = np.clip((cloud - 0.15) * 1.4, 0.0, 1.0) * np.clip(1.0 - np.abs(y - 0.26) / 0.24, 0.0, 1.0)
    r = r * (1.0 - 0.55 * cloud_mask) + 246.0 * (0.55 * cloud_mask)
    g = g * (1.0 - 0.55 * cloud_mask) + 245.0 * (0.55 * cloud_mask)
    b = b * (1.0 - 0.55 * cloud_mask) + 248.0 * (0.55 * cloud_mask)

    # Ground plane
    ground = y >= horizon
    t_g = np.clip((y - horizon) / (1.0 - horizon), 0.0, 1.0)
    r = np.where(ground, 118.0 + 38.0 * t_g - 20.0 * np.sin(x * 9.0), r)
    g = np.where(ground, 128.0 + 22.0 * (1.0 - t_g) + 12.0 * np.cos(x * 15.0), g)
    b = np.where(ground, 102.0 + 26.0 * t_g, b)

    # Sun glow near top-right
    dist_sun = np.sqrt(((x - 0.80) * (width / height)) ** 2 + (y - 0.18) ** 2)
    glow = np.exp(-dist_sun * dist_sun * 14.0)
    r += 85.0 * glow
    g += 68.0 * glow
    b += 26.0 * glow

    # Stack RGB
    img = np.stack([r, g, b], axis=-1)

    # Architectural buildings on left-center (crisp rectangles + window grids)
    buildings = [
        (0.06, 0.24, 0.22, 0.62, (166, 152, 138)),
        (0.20, 0.36, 0.34, 0.64, (84, 102, 128)),
        (0.33, 0.49, 0.44, 0.63, (192, 184, 170)),
        (0.47, 0.60, 0.38, 0.62, (124, 92, 78)),
    ]
    for x0f, x1f, y0f, y1f, col in buildings:
        x0, x1 = int(x0f * width), int(x1f * width)
        y0, y1 = int(y0f * height), int(y1f * height)
        img[y0:y1, x0:x1] = col
        # Side shading stripe
        xs = x0 + max(1, int((x1 - x0) * 0.72))
        img[y0:y1, xs:x1] *= 0.78
        # Window grid
        rows, cols = 7, 5
        bh = y1 - y0
        bw = xs - x0
        for rr in range(rows):
            for cc in range(cols):
                wy0 = y0 + int((rr + 0.25) * bh / rows)
                wy1 = y0 + int((rr + 0.72) * bh / rows)
                wx0 = x0 + int((cc + 0.22) * bw / cols)
                wx1 = x0 + int((cc + 0.75) * bw / cols)
                lit = (rr * 7 + cc * 13) % 5 == 0
                img[wy0:wy1, wx0:wx1] = (242, 224, 168) if lit else (36, 52, 78)

    # Foliage cluster on right (high-frequency organic texture)
    fy0, fy1 = int(0.38 * height), int(0.70 * height)
    fx0, fx1 = int(0.62 * width), int(0.96 * width)
    yy, xx = np.mgrid[fy0:fy1, fx0:fx1]
    ny = (yy - (fy0 + fy1) * 0.5) / ((fy1 - fy0) * 0.5)
    nx = (xx - (fx0 + fx1) * 0.5) / ((fx1 - fx0) * 0.5)
    leaf_mask = (nx * nx + ny * ny) < (0.85 + 0.16 * np.sin(nx * 11.0) * np.cos(ny * 9.0))
    leaf_noise = rng.normal(0.0, 26.0, size=(fy1 - fy0, fx1 - fx0)).astype(np.float32)
    wave = 20.0 * np.sin(xx * 0.19) * np.cos(yy * 0.23) + 14.0 * np.sin((xx + yy) * 0.43)
    fol_r = 46.0 + 0.65 * (wave + leaf_noise)
    fol_g = 112.0 + 1.05 * (wave + leaf_noise)
    fol_b = 38.0 + 0.45 * (wave + leaf_noise)
    region = img[fy0:fy1, fx0:fx1]
    region[..., 0] = np.where(leaf_mask, fol_r, region[..., 0])
    region[..., 1] = np.where(leaf_mask, fol_g, region[..., 1])
    region[..., 2] = np.where(leaf_mask, fol_b, region[..., 2])

    # Fine grass/pavement texture in lower band
    gy0 = int(0.64 * height)
    g_h = height - gy0
    g_noise = rng.normal(0.0, 9.0, size=(g_h, width, 1)).astype(np.float32)
    img[gy0:, :, :] += g_noise

    # Skin-tone and calibrated object color patches in foreground
    patches = [
        (0.08, 0.72, 0.17, 0.88, (222, 178, 142)),  # light-medium skin tone
        (0.18, 0.72, 0.27, 0.88, (168, 118, 84)),   # medium-deep skin tone
        (0.28, 0.72, 0.37, 0.88, (96, 62, 42)),     # deep skin tone
        (0.40, 0.73, 0.48, 0.87, (206, 48, 52)),    # crimson object
        (0.49, 0.73, 0.57, 0.87, (38, 116, 204)),   # cobalt object
        (0.58, 0.73, 0.66, 0.87, (236, 188, 36)),   # ochre object
        (0.67, 0.73, 0.75, 0.87, (238, 238, 240)),  # neutral white
        (0.76, 0.73, 0.84, 0.87, (124, 126, 130)),  # neutral mid-gray
        (0.85, 0.73, 0.93, 0.87, (28, 30, 34)),     # neutral dark
    ]
    for x0f, y0f, x1f, y1f, col in patches:
        img[int(y0f * height):int(y1f * height), int(x0f * width):int(x1f * width)] = col

    # Subtle global sensor grain (keeps photo realistic for JPEG/SSIMULACRA2)
    grain = rng.normal(0.0, 1.8, size=(height, width, 1)).astype(np.float32)
    img += grain

    return np.clip(img, 0, 255).astype(np.uint8)


def make_upright_orientation_card(w: int = 240, h: int = 160) -> Image.Image:
    """Asymmetrical 4-quadrant card with crisp UP arrow and corner markers."""
    img = Image.new("RGB", (w, h), (255, 255, 255))
    d = ImageDraw.Draw(img)
    hw, hh = w // 2, h // 2
    d.rectangle([0, 0, hw - 1, hh - 1], fill=(220, 50, 50))       # TL Red
    d.rectangle([hw, 0, w - 1, hh - 1], fill=(40, 165, 80))      # TR Green
    d.rectangle([0, hh, hw - 1, h - 1], fill=(40, 95, 215))      # BL Blue
    d.rectangle([hw, hh, w - 1, h - 1], fill=(235, 195, 35))     # BR Yellow

    # Crisp dark border + asymmetrical white marker dot in TL
    d.rectangle([0, 0, w - 1, h - 1], outline=(20, 20, 24), width=3)
    d.ellipse([int(w * 0.08), int(h * 0.10), int(w * 0.18), int(h * 0.25)], fill=(255, 255, 255))

    # Centered upward arrow
    cx = w // 2
    arrow = [
        (cx, int(h * 0.12)),
        (cx + int(w * 0.16), int(h * 0.42)),
        (cx + int(w * 0.06), int(h * 0.42)),
        (cx + int(w * 0.06), int(h * 0.84)),
        (cx - int(w * 0.06), int(h * 0.84)),
        (cx - int(w * 0.06), int(h * 0.42)),
        (cx - int(w * 0.16), int(h * 0.42)),
    ]
    d.polygon(arrow, fill=(18, 22, 32), outline=(255, 255, 255))
    return img


def inverse_exif_orient(upright: Image.Image, orient: int) -> Image.Image:
    """Return stored raw image such that applying EXIF orientation `orient` yields `upright`."""
    arr = np.asarray(upright)
    if orient == 1:
        stored = arr
    elif orient == 2:
        stored = np.fliplr(arr)
    elif orient == 3:
        stored = np.rot90(arr, 2)
    elif orient == 4:
        stored = np.flipud(arr)
    elif orient == 5:
        stored = np.transpose(arr, (1, 0, 2))
    elif orient == 6:
        stored = np.rot90(arr, 1)  # CCW 90 so EXIF 6 (CW 90) restores upright
    elif orient == 7:
        stored = np.transpose(np.rot90(arr, 2), (1, 0, 2))
    elif orient == 8:
        stored = np.rot90(arr, 3)  # CW 90 so EXIF 8 (CCW 90) restores upright
    else:
        raise ValueError(f"bad orientation {orient}")
    return Image.fromarray(np.ascontiguousarray(stored), mode="RGB")


def cubic_bezier(p0, p1, p2, p3, n: int = 80) -> list[tuple[float, float]]:
    pts = []
    for i in range(n + 1):
        t = i / n
        mt = 1.0 - t
        x = mt**3 * p0[0] + 3 * mt**2 * t * p1[0] + 3 * mt * t**2 * p2[0] + t**3 * p3[0]
        y = mt**3 * p0[1] + 3 * mt**2 * t * p1[1] + 3 * mt * t**2 * p2[1] + t**3 * p3[1]
        pts.append((x, y))
    return pts


def draw_signature_strokes(draw: ImageDraw.ImageDraw, w: int, h: int, ink: tuple[int, int, int], scale: float = 1.0) -> None:
    """Draw a cursive-like procedural synthetic signature (no real person)."""
    strokes = [
        [(0.10, 0.66), (0.16, 0.18), (0.28, 0.16), (0.23, 0.72)],
        [(0.23, 0.72), (0.29, 0.42), (0.37, 0.45), (0.35, 0.68)],
        [(0.35, 0.68), (0.43, 0.25), (0.50, 0.28), (0.48, 0.64)],
        [(0.48, 0.64), (0.56, 0.46), (0.64, 0.70), (0.71, 0.44)],
        [(0.71, 0.44), (0.78, 0.28), (0.84, 0.62), (0.89, 0.48)],
    ]
    for s in strokes:
        pts = cubic_bezier(*[(px * w, py * h) for px, py in s], n=90)
        for i in range(len(pts) - 1):
            t = i / (len(pts) - 1)
            width = max(1, int(round((2.6 + 1.8 * math.sin(t * math.pi)) * scale)))
            draw.line([pts[i], pts[i + 1]], fill=ink, width=width)
    # Flourish underline
    u_pts = cubic_bezier((0.08 * w, 0.79 * h), (0.36 * w, 0.71 * h), (0.64 * w, 0.85 * h), (0.91 * w, 0.74 * h), n=90)
    for i in range(len(u_pts) - 1):
        t = i / (len(u_pts) - 1)
        width = max(1, int(round((2.0 * (1.0 - 0.5 * t)) * scale)))
        draw.line([u_pts[i], u_pts[i + 1]], fill=ink, width=width)


def generate_signature_shadowed(out_path: Path, rng: np.random.Generator) -> None:
    w, h = 600, 240
    # Draw crisp signature on transparent canvas, then rotate ~5 deg
    sig_layer = Image.new("L", (w, h), 255)
    d = ImageDraw.Draw(sig_layer)
    draw_signature_strokes(d, w, h, ink=24, scale=1.0)
    sig_layer = sig_layer.rotate(5.0, resample=Image.Resampling.BICUBIC, fillcolor=255)
    sig_alpha = np.clip((255.0 - np.asarray(sig_layer, dtype=np.float32)) / 235.0, 0.0, 1.0)

    # Off-white textured paper with strong diagonal lighting shadow
    y = np.linspace(0.0, 1.0, h, dtype=np.float32)[:, np.newaxis]
    x = np.linspace(0.0, 1.0, w, dtype=np.float32)[np.newaxis, :]
    diag = np.clip(0.72 * x + 0.48 * y, 0.0, 1.0)
    base_luma = 248.0 - 118.0 * (diag ** 1.15)
    paper_noise = rng.normal(0.0, 3.8, size=(h, w)).astype(np.float32)
    fiber = 3.0 * np.sin(y * 190.0 + x * 4.0) * np.cos(x * 130.0)
    paper_r = np.clip(base_luma + 3.0 + paper_noise + fiber, 0, 255)
    paper_g = np.clip(base_luma + 0.0 + paper_noise + fiber, 0, 255)
    paper_b = np.clip(base_luma - 7.0 + paper_noise + fiber, 0, 255)

    # Blend black/dark-charcoal ink onto paper
    ink_val = 20.0 + 18.0 * diag
    r = paper_r * (1.0 - sig_alpha) + ink_val * sig_alpha
    g = paper_g * (1.0 - sig_alpha) + ink_val * sig_alpha
    b = paper_b * (1.0 - sig_alpha) + (ink_val + 4.0) * sig_alpha

    img = np.stack([r, g, b], axis=-1)
    # Stray dust specks
    for _ in range(45):
        px = int(rng.integers(5, w - 5))
        py = int(rng.integers(5, h - 5))
        rad = int(rng.integers(1, 3))
        img[max(0, py - rad):min(h, py + rad), max(0, px - rad):min(w, px + rad)] *= rng.uniform(0.15, 0.45)

    Image.fromarray(np.clip(img, 0, 255).astype(np.uint8), mode="RGB").save(
        out_path, format="JPEG", quality=88, progressive=False
    )


def generate_small_clean_sig(out_path: Path) -> None:
    w, h = 420, 180
    img = Image.new("RGB", (w, h), (255, 255, 255))
    d = ImageDraw.Draw(img)
    draw_signature_strokes(d, w, h, ink=(12, 14, 18), scale=0.82)
    img.save(out_path, format="PNG")


def generate_thumb_impression(out_path: Path, rng: np.random.Generator) -> None:
    w, h = 480, 480
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    cx, cy = w * 0.50, h * 0.50
    dx = (x - cx) / (w * 0.30)
    dy = (y - cy) / (h * 0.39)
    r = np.sqrt(dx * dx + dy * dy)
    # Smooth two-pole whorl/loop ridge field (C-infinity, zero branch-cut seam)
    warp = 0.06 * np.sin(dy * 5.2 + dx * 3.1) + 0.045 * np.cos(dx * 6.8 - dy * 4.3)
    r1 = np.sqrt((dx - 0.06) ** 2 + (dy + 0.05) ** 2)
    r2 = np.sqrt((dx + 0.05) ** 2 + (dy - 0.04) ** 2)
    phase = (0.55 * r1 + 0.45 * r2 + warp) * 92.0 + 0.55 * np.sin(dy * 4.0) * dx * 4.0 + 0.35 * np.cos(dx * 3.5) * dy * 3.0
    ridges = np.sin(phase)
    ridge_ink = np.clip((ridges - 0.02) * 1.48, 0.0, 1.0) ** 0.72

    # Elliptical ink pressure envelope + subtle natural dry spots & pore noise
    env = np.clip(1.0 - (r ** 2.8), 0.0, 1.0)
    pressure = np.clip(
        0.90
        + 0.15 * np.sin(x * 0.028 + y * 0.021)
        - 0.26 * np.exp(-((dx - 0.36) ** 2 + (dy + 0.28) ** 2) * 8.0)
        - 0.14 * np.exp(-((dx + 0.42) ** 2 + (dy - 0.32) ** 2) * 10.0),
        0.30,
        1.0,
    )
    pore_noise = rng.normal(0.0, 0.11, size=(h, w)).astype(np.float32)
    # Tiny white ink pores along ridges
    pores = (rng.random(size=(h, w)) > 0.992).astype(np.float32) * 0.45
    ink_strength = np.clip((ridge_ink - pores) * env * pressure + pore_noise * env * ridge_ink, 0.0, 1.0)

    # Subtle off-white paper with faint noise
    paper = 246.0 + rng.normal(0.0, 2.2, size=(h, w)).astype(np.float32)
    # Classic Indian application blue ink (#1B3B8C)
    ir = paper * (1.0 - ink_strength) + 27.0 * ink_strength
    ig = paper * (1.0 - ink_strength) + 56.0 * ink_strength
    ib = (paper - 2.0) * (1.0 - ink_strength) + 148.0 * ink_strength

    img = np.stack([ir, ig, ib], axis=-1)
    Image.fromarray(np.clip(img, 0, 255).astype(np.uint8), mode="RGB").save(
        out_path, format="JPEG", quality=90, progressive=False
    )


def generate_marksheet_scan(out_path: Path, rng: np.random.Generator) -> bool:
    """Create a 1200x1600 synthetic shadowed exam marksheet with crisp tables + Devanagari via Pango."""
    w, h = 1200, 1600
    base = Image.new("RGB", (w, h), (250, 249, 245))
    d = ImageDraw.Draw(base)

    # Outer double border
    d.rectangle([52, 52, w - 52, h - 52], outline=(28, 32, 40), width=4)
    d.rectangle([66, 66, w - 66, h - 66], outline=(55, 62, 74), width=2)

    f_title = load_font(FONT_LATIN_BOLD, 34)
    f_sub = load_font(FONT_LATIN_REG, 22)
    f_hdr = load_font(FONT_LATIN_BOLD, 20)
    f_body = load_font(FONT_LATIN_REG, 20)
    f_small = load_font(FONT_LATIN_REG, 17)

    # English header (synthetic board, zero PII)
    d.text((w // 2, 108), "MODEL SYNTHETIC EXAMINATION BOARD", fill=(20, 28, 44), font=f_title, anchor="mm")
    d.text((w // 2, 152), "SAMPLE MARKSHEET — TEST FIXTURE ONLY (NO PERSONAL DATA)", fill=(65, 74, 90), font=f_sub, anchor="mm")

    # Render properly shaped Devanagari line via ImageMagick Pango
    deva_used = False
    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tf:
        deva_png = Path(tf.name)
    try:
        pango_text = (
            '<span font="Noto Sans Devanagari Bold 24" foreground="#182238">'
            "माध्यमिक परीक्षा अंकतालिका (नमूना परीक्षण दस्तावेज़)"
            "</span>"
        )
        run_cmd(["magick", "-background", "#faf9f5", f"pango:{pango_text}", str(deva_png)])
        deva_img = Image.open(deva_png).convert("RGB")
        px = (w - deva_img.width) // 2
        base.paste(deva_img, (px, 182))
        deva_used = True
    finally:
        deva_png.unlink(missing_ok=True)

    # Metadata block
    d.line([96, 250, w - 96, 250], fill=(40, 48, 62), width=2)
    meta_rows = [
        ("Candidate Name", "SAMPLE CANDIDATE 0001", "Roll No.", "2026-TEST-0042"),
        ("Session", "APRIL 2026 (SYNTHETIC)", "Centre Code", "9999"),
        ("Group", "SCIENCE / GENERAL", "Result", "PASSED"),
    ]
    y_cursor = 276
    for k1, v1, k2, v2 in meta_rows:
        d.text((112, y_cursor), f"{k1}:", fill=(60, 68, 82), font=f_hdr)
        d.text((310, y_cursor), v1, fill=(18, 22, 30), font=f_body)
        d.text((690, y_cursor), f"{k2}:", fill=(60, 68, 82), font=f_hdr)
        d.text((860, y_cursor), v2, fill=(18, 22, 30), font=f_body)
        y_cursor += 46

    # Crisp marks table
    tx0, tx1 = 96, w - 96
    ty0 = 448
    row_h = 64
    col_xs = [tx0, 210, 620, 770, 920, tx1]
    headers = ["CODE", "SUBJECT", "MAX", "MIN", "OBTAINED"]
    rows = [
        ("101", "English Core", "100", "33", "088"),
        ("102", "Hindi / Devanagari", "100", "33", "091"),
        ("201", "Mathematics", "100", "33", "095"),
        ("202", "Physics (Theory + Lab)", "100", "33", "084"),
        ("203", "Chemistry (Theory + Lab)", "100", "33", "087"),
        ("204", "Computer Science", "100", "33", "093"),
        ("301", "General Studies", "100", "33", "082"),
        ("TOTAL", "Aggregate Score", "700", "231", "620"),
    ]
    d.rectangle([tx0, ty0, tx1, ty0 + row_h], fill=(230, 235, 244), outline=(22, 26, 36), width=2)
    for i, label in enumerate(headers):
        cx = (col_xs[i] + col_xs[i + 1]) // 2
        d.text((cx, ty0 + row_h // 2), label, fill=(20, 28, 44), font=f_hdr, anchor="mm")

    for r_idx, vals in enumerate(rows):
        ry0 = ty0 + (r_idx + 1) * row_h
        ry1 = ry0 + row_h
        fill = (242, 245, 249) if r_idx == len(rows) - 1 else (252, 251, 248)
        d.rectangle([tx0, ry0, tx1, ry1], fill=fill, outline=(36, 42, 54), width=2)
        for c_idx, val in enumerate(vals):
            if c_idx == 1:
                d.text((col_xs[c_idx] + 18, (ry0 + ry1) // 2), val, fill=(18, 22, 30), font=f_hdr if r_idx == len(rows) - 1 else f_body, anchor="lm")
            else:
                cx = (col_xs[c_idx] + col_xs[c_idx + 1]) // 2
                d.text((cx, (ry0 + ry1) // 2), val, fill=(18, 22, 30), font=f_hdr if r_idx == len(rows) - 1 else f_body, anchor="mm")

    for cx in col_xs:
        d.line([cx, ty0, cx, ty0 + (len(rows) + 1) * row_h], fill=(28, 34, 46), width=2)

    # Extra Devanagari footer note rendered cleanly via Pango
    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tf:
        note_png = Path(tf.name)
    try:
        note_text = (
            '<span font="Noto Sans Devanagari Regular 18" foreground="#283244">'
            "टिप्पणी: यह फ़ाइल केवल छवि संपीड़न एवं पठनीयता परीक्षण हेतु कृत्रिम रूप से बनाई गई है।"
            "</span>"
        )
        run_cmd(["magick", "-background", "#faf9f5", f"pango:{note_text}", str(note_png)])
        note_img = Image.open(note_png).convert("RGB")
        base.paste(note_img, (112, 1120))
    finally:
        note_png.unlink(missing_ok=True)

    # Fine-stroke ruled lines + signature block
    d.text((112, 1210), "Percentage: 88.57%     Division: FIRST (DISTINCTION)", fill=(20, 28, 44), font=f_hdr)
    d.text((112, 1260), "Verification code: SYNTH-0000-TEST-2026 (Not valid for official use)", fill=(70, 78, 92), font=f_small)
    d.line([112, 1430, 410, 1430], fill=(40, 46, 56), width=2)
    d.text((261, 1456), "Sample Controller Seal", fill=(55, 62, 74), font=f_small, anchor="mm")
    d.line([w - 410, 1430, w - 112, 1430], fill=(40, 46, 56), width=2)
    d.text((w - 261, 1456), "Synthetic Signatory", fill=(55, 62, 74), font=f_small, anchor="mm")

    # Subtle scan tilt + lighting gradient + grain
    tilted = base.rotate(1.1, resample=Image.Resampling.BICUBIC, fillcolor=(230, 228, 222))
    arr = np.asarray(tilted, dtype=np.float32)
    yy = np.linspace(0.0, 1.0, h, dtype=np.float32)[:, np.newaxis]
    xx = np.linspace(0.0, 1.0, w, dtype=np.float32)[np.newaxis, :]
    shadow = 1.0 - 0.16 * (xx * 0.65 + yy * 0.35) - 0.08 * np.exp(-((xx - 0.12) ** 2 + (yy - 0.85) ** 2) * 5.0)
    noise = rng.normal(0.0, 2.2, size=(h, w, 1)).astype(np.float32)
    arr = np.clip(arr * shadow[..., np.newaxis] + noise, 0, 255).astype(np.uint8)
    Image.fromarray(arr, mode="RGB").save(out_path, format="PNG")
    return deva_used


def generate_screenshot_ui(out_path: Path) -> None:
    w, h = 1280, 800
    img = Image.new("RGB", (w, h), (246, 248, 251))
    d = ImageDraw.Draw(img)
    f_logo = load_font(FONT_LATIN_BOLD, 22)
    f_h1 = load_font(FONT_LATIN_BOLD, 28)
    f_card_t = load_font(FONT_LATIN_BOLD, 17)
    f_body = load_font(FONT_LATIN_REG, 14)
    f_mono = load_font(FONT_LATIN_REG, 13)

    # Top bar
    d.rectangle([0, 0, w, 58], fill=(255, 255, 255))
    d.line([0, 58, w, 58], fill=(224, 230, 240), width=1)
    d.rounded_rectangle([24, 15, 52, 43], radius=6, fill=(35, 72, 214))
    d.text((64, 29), "compressit", fill=(20, 33, 61), font=f_logo, anchor="lm")
    d.rounded_rectangle([1090, 14, 1252, 44], radius=6, fill=(235, 241, 255), outline=(186, 206, 252), width=1)
    d.text((1171, 29), "Local processing", fill=(35, 72, 214), font=f_mono, anchor="mm")

    # Sidebar
    d.rectangle([0, 59, 232, h], fill=(255, 255, 255))
    d.line([232, 59, 232, h], fill=(224, 230, 240), width=1)
    nav = ["Overview", "Image compressor", "Requirement parser", "Check my file", "Batch queue", "Privacy notes"]
    for i, item in enumerate(nav):
        ny = 84 + i * 44
        if i == 1:
            d.rounded_rectangle([14, ny, 218, ny + 36], radius=6, fill=(235, 241, 255))
            d.text((30, ny + 18), item, fill=(35, 72, 214), font=f_card_t, anchor="lm")
        else:
            d.text((30, ny + 18), item, fill=(86, 96, 122), font=f_body, anchor="lm")

    # Main content card
    d.text((272, 92), "Compress images to exact portal limits", fill=(20, 33, 61), font=f_h1)
    d.text((272, 134), "Files never leave your device. Verify target KB range before uploading.", fill=(86, 96, 122), font=f_body)

    cards = [
        (272, 180, 740, 390, "Photograph preset", "200 x 230 px  |  20 - 50 KB  |  JPG"),
        (764, 180, 1232, 390, "Signature preset", "140 x 60 px  |  10 - 20 KB  |  JPG"),
    ]
    for x0, y0, x1, y1, title, meta in cards:
        d.rounded_rectangle([x0, y0, x1, y1], radius=12, fill=(255, 255, 255), outline=(218, 224, 236), width=1)
        d.text((x0 + 24, y0 + 36), title, fill=(20, 33, 61), font=f_card_t)
        d.text((x0 + 24, y0 + 68), meta, fill=(86, 96, 122), font=f_mono)
        # Simulated limit gauge bar
        bx0, by0, bx1, by1 = x0 + 24, y0 + 118, x1 - 24, y0 + 132
        d.rounded_rectangle([bx0, by0, bx1, by1], radius=6, fill=(230, 235, 244))
        d.rounded_rectangle([bx0, by0, bx0 + int((bx1 - bx0) * 0.72), by1], radius=6, fill=(15, 122, 85))
        d.rounded_rectangle([x0 + 24, y0 + 154, x0 + 152, y0 + 188], radius=6, fill=(35, 72, 214))
        d.text((x0 + 88, y0 + 171), "Apply rule", fill=(255, 255, 255), font=f_body, anchor="mm")

    # Table panel
    d.rounded_rectangle([272, 420, 1232, 744], radius=12, fill=(255, 255, 255), outline=(218, 224, 236), width=1)
    d.text((296, 448), "Recent synthetic test runs", fill=(20, 33, 61), font=f_card_t)
    d.line([272, 482, 1232, 482], fill=(224, 230, 240), width=1)
    table_rows = [
        ("sample_photo_01.jpg", "200x230", "38.4 KB", "Fits target", (15, 122, 85)),
        ("sample_sig_02.jpg", "140x60", "16.2 KB", "Fits target", (15, 122, 85)),
        ("sample_scan_03.png", "1200x1600", "218.9 KB", "Check contrast", (154, 91, 0)),
        ("sample_thumb_04.jpg", "240x240", "41.1 KB", "Preserved ridges", (15, 122, 85)),
        ("sample_ui_05.png", "1280x800", "94.7 KB", "Lossless crisp", (35, 72, 214)),
    ]
    for idx, (fname, dims, size, status, scol) in enumerate(table_rows):
        ry = 504 + idx * 46
        if idx > 0:
            d.line([296, ry - 8, 1208, ry - 8], fill=(238, 241, 247), width=1)
        d.text((296, ry + 12), fname, fill=(20, 33, 61), font=f_mono, anchor="lm")
        d.text((640, ry + 12), dims, fill=(86, 96, 122), font=f_mono, anchor="lm")
        d.text((820, ry + 12), size, fill=(20, 33, 61), font=f_mono, anchor="lm")
        d.rounded_rectangle([990, ry - 1, 1188, ry + 25], radius=12, fill=(242, 245, 250))
        d.text((1089, ry + 12), status, fill=scol, font=f_mono, anchor="mm")

    img.save(out_path, format="PNG")


def generate_flat_graphic(out_path: Path) -> None:
    svg = """<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400" viewBox="0 0 600 400">
  <rect width="600" height="400" fill="#F6F8FB"/>
  <rect x="30" y="30" width="540" height="340" rx="28" fill="#14213D"/>
  <circle cx="170" cy="200" r="96" fill="#2348D6"/>
  <circle cx="170" cy="200" r="56" fill="#F6F8FB"/>
  <polygon points="170,136 226,232 114,232" fill="#0F7A55"/>
  <rect x="306" y="108" width="214" height="44" rx="10" fill="#FFFFFF"/>
  <rect x="306" y="178" width="164" height="44" rx="10" fill="#F5A623"/>
  <rect x="306" y="248" width="118" height="44" rx="10" fill="#0F7A55"/>
  <rect x="444" y="248" width="76" height="44" rx="10" fill="#E04F5F"/>
  <rect x="490" y="178" width="30" height="44" rx="10" fill="#2348D6"/>
</svg>"""
    with tempfile.NamedTemporaryFile(suffix=".svg", mode="w", delete=False) as tf:
        tf.write(svg)
        svg_path = Path(tf.name)
    try:
        run_cmd(["rsvg-convert", "-w", "600", "-h", "400", "-o", str(out_path), str(svg_path)])
    finally:
        svg_path.unlink(missing_ok=True)


def generate_transparent_logo(out_path: Path) -> None:
    svg = """<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <radialGradient id="halo" cx="50%" cy="50%" r="48%">
      <stop offset="55%" stop-color="#2348D6" stop-opacity="0.38"/>
      <stop offset="100%" stop-color="#2348D6" stop-opacity="0.0"/>
    </radialGradient>
  </defs>
  <circle cx="256" cy="256" r="240" fill="url(#halo)"/>
  <circle cx="256" cy="256" r="168" fill="#14213D" fill-opacity="0.92"/>
  <circle cx="256" cy="256" r="126" fill="none" stroke="#FFFFFF" stroke-opacity="0.85" stroke-width="16"/>
  <rect x="166" y="220" width="180" height="72" rx="18" fill="#0F7A55"/>
  <circle cx="206" cy="256" r="18" fill="#FFFFFF" fill-opacity="0.95"/>
  <rect x="242" y="242" width="76" height="28" rx="10" fill="#FFFFFF" fill-opacity="0.72"/>
  <path d="M196 168 L256 118 L316 168" fill="none" stroke="#F5A623" stroke-width="18" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="0.88"/>
</svg>"""
    with tempfile.NamedTemporaryFile(suffix=".svg", mode="w", delete=False) as tf:
        tf.write(svg)
        svg_path = Path(tf.name)
    try:
        run_cmd(["rsvg-convert", "-w", "512", "-h", "512", "-o", str(out_path), str(svg_path)])
    finally:
        svg_path.unlink(missing_ok=True)


def generate_png_16bit(out_path: Path) -> None:
    """Write a genuine 16-bit/channel RGB PNG with smooth gradients across full 0..65535 range."""
    w, h = 512, 512
    x = np.linspace(0, 65535, w, dtype=np.float64)[np.newaxis, :]
    y = np.linspace(0, 65535, h, dtype=np.float64)[:, np.newaxis]
    r = np.clip(np.broadcast_to(x, (h, w)), 0, 65535).astype(">u2")
    g = np.clip(np.broadcast_to(y, (h, w)), 0, 65535).astype(">u2")
    b = np.clip(65535.0 - 0.5 * (x + y) + 8192.0 * np.sin((x / 65535.0) * math.pi * 6.0), 0, 65535).astype(">u2")
    rgb16 = np.stack([r, g, b], axis=-1)

    scanlines = np.concatenate(
        [np.zeros((h, 1), dtype=np.uint8), rgb16.view(np.uint8).reshape(h, w * 6)],
        axis=1,
    )
    ihdr = struct.pack(">IIBBBBB", w, h, 16, 2, 0, 0, 0)  # 16-bit RGB
    idat = zlib.compress(scanlines.tobytes(), level=6)
    data = b"\x89PNG\r\n\x1a\n" + png_chunk(b"IHDR", ihdr) + png_chunk(b"IDAT", idat) + png_chunk(b"IEND", b"")
    out_path.write_bytes(data)


def generate_cmyk_jpeg(out_path: Path) -> None:
    w, h = 480, 320
    img = Image.new("RGB", (w, h), (255, 255, 255))
    d = ImageDraw.Draw(img)
    patches = [
        (0, 255, 255),   # Cyan
        (255, 0, 255),   # Magenta
        (255, 255, 0),   # Yellow
        (10, 10, 10),    # Black
        (225, 40, 40),   # Red
        (35, 185, 70),   # Green
        (35, 85, 225),   # Blue
        (132, 132, 132), # Neutral gray
    ]
    pw = w // 4
    ph = h // 2
    for idx, col in enumerate(patches):
        gx, gy = idx % 4, idx // 4
        d.rectangle([gx * pw, gy * ph, (gx + 1) * pw - 1, (gy + 1) * ph - 1], fill=col)
    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tf:
        tmp_png = Path(tf.name)
    try:
        img.save(tmp_png, format="PNG")
        run_cmd(["magick", str(tmp_png), "-colorspace", "CMYK", "-quality", "90", "-interlace", "None", str(out_path)])
    finally:
        tmp_png.unlink(missing_ok=True)


def generate_animations(apng_path: Path, webp_path: Path) -> None:
    frames_dir = Path(tempfile.mkdtemp(prefix="compressit_anim_"))
    try:
        w, h = 128, 128
        colors = [
            (35, 72, 214),
            (15, 122, 85),
            (235, 155, 28),
            (215, 62, 74),
            (116, 68, 205),
            (20, 33, 61),
        ]
        for i, col in enumerate(colors):
            im = Image.new("RGBA", (w, h), (246, 248, 251, 255))
            d = ImageDraw.Draw(im)
            ang = (i / len(colors)) * math.tau
            cx = int(w * 0.5 + math.cos(ang) * 32)
            cy = int(h * 0.5 + math.sin(ang) * 32)
            d.ellipse([20, 20, w - 20, h - 20], outline=(210, 218, 232, 255), width=6)
            d.ellipse([cx - 18, cy - 18, cx + 18, cy + 18], fill=col + (255,))
            im.save(frames_dir / f"frame_{i:02d}.png", format="PNG")

        run_cmd([
            "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
            "-framerate", "6", "-i", str(frames_dir / "frame_%02d.png"),
            "-plays", "0", "-c:v", "apng", str(apng_path),
        ])
        run_cmd([
            "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
            "-framerate", "6", "-i", str(frames_dir / "frame_%02d.png"),
            "-loop", "0", "-c:v", "libwebp_anim", "-lossless", "0", "-q:v", "80",
            str(webp_path),
        ])
    finally:
        shutil.rmtree(frames_dir, ignore_errors=True)


def generate_pdf_bytes(*, encrypted: bool) -> bytes:
    """Build a minimal valid PDF 1.4 with accurate byte offsets in xref."""
    objs: list[bytes] = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> >>\nendobj\n",
    ]
    if encrypted:
        objs.append(
            b"4 0 obj\n<< /Filter /Standard /V 1 /R 2 /P -4 "
            b"/O <0000000000000000000000000000000000000000000000000000000000000000> "
            b"/U <0000000000000000000000000000000000000000000000000000000000000000> >>\nendobj\n"
        )
    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = [0]
    for obj in objs:
        offsets.append(len(out))
        out.extend(obj)
    xref_pos = len(out)
    out.extend(f"xref\n0 {len(offsets)}\n".encode("ascii"))
    out.extend(b"0000000000 65535 f \n")
    for off in offsets[1:]:
        out.extend(f"{off:010d} 00000 n \n".encode("ascii"))
    trailer_extra = " /Encrypt 4 0 R /ID [<00112233445566778899AABBCCDDEEFF> <00112233445566778899AABBCCDDEEFF>]" if encrypted else ""
    out.extend(
        f"trailer\n<< /Size {len(offsets)} /Root 1 0 R{trailer_extra} >>\n"
        f"startxref\n{xref_pos}\n%%EOF\n".encode("ascii")
    )
    return bytes(out)


def generate_batch_images(rng: np.random.Generator) -> list[str]:
    names: list[str] = []
    for i in range(1, 15):
        name = f"batch-{i:02d}.jpg"
        w, h = 320, 240
        yy = np.linspace(0, 1, h, dtype=np.float32)[:, np.newaxis]
        xx = np.linspace(0, 1, w, dtype=np.float32)[np.newaxis, :]
        phase = i * 0.55
        r = np.broadcast_to(128 + 100 * np.sin(xx * (3.0 + i * 0.25) + phase), (h, w))
        g = np.broadcast_to(128 + 100 * np.cos(yy * (2.5 + i * 0.18) - phase), (h, w))
        b = 128 + 90 * np.sin((xx + yy) * (2.0 + i * 0.15) + phase * 0.5)
        arr = np.stack([r, g, b], axis=-1) + rng.normal(0, 3.0, size=(h, w, 3))
        im = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), mode="RGB")
        d = ImageDraw.Draw(im)
        d.rounded_rectangle([18, 18, 108, 60], radius=8, fill=(20, 33, 61))
        d.text((63, 39), f"#{i:02d}", fill=(255, 255, 255), font=load_font(FONT_LATIN_BOLD, 20), anchor="mm")
        im.save(OUT_DIR / name, format="JPEG", quality=82, progressive=False)
        names.append(name)
    return names


def inspect_jpeg_markers(data: bytes) -> dict[str, Any]:
    i = 2
    sof = None
    has_eoi = False
    has_app1_exif = False
    has_app1_xmp = False
    has_app2_icc = False
    has_com = False
    sof_components = None
    while i + 1 < len(data):
        if data[i] != 0xFF:
            break
        while i < len(data) and data[i] == 0xFF:
            i += 1
        if i >= len(data):
            break
        marker = data[i]
        i += 1
        if marker == 0xD9:
            has_eoi = True
            break
        if marker == 0xDA:  # SOS — scan entropy-coded data to check trailing EOI
            has_eoi = data.endswith(b"\xff\xd9") or (b"\xff\xd9" in data[i:])
            break
        if marker in (0xD8, 0x01) or (0xD0 <= marker <= 0xD7):
            continue
        if i + 2 > len(data):
            break
        seg_len = struct.unpack_from(">H", data, i)[0]
        payload = data[i + 2 : i + seg_len]
        if marker in (0xC0, 0xC1, 0xC2):
            sof = f"SOF{marker - 0xC0}"
            if len(payload) >= 6:
                sof_components = payload[5]
        elif marker == 0xE1:
            if payload.startswith(b"Exif\x00\x00"):
                has_app1_exif = True
            elif payload.startswith(b"http://ns.adobe.com/xap/1.0/\x00"):
                has_app1_xmp = True
        elif marker == 0xE2 and payload.startswith(b"ICC_PROFILE\x00"):
            has_app2_icc = True
        elif marker == 0xFE:
            has_com = True
        i += seg_len
    return {
        "sof": sof,
        "progressive": sof == "SOF2",
        "sofComponents": sof_components,
        "hasEoi": has_eoi,
        "hasExif": has_app1_exif,
        "hasXmp": has_app1_xmp,
        "hasIcc": has_app2_icc,
        "hasCom": has_com,
    }


def inspect_png_chunks(data: bytes) -> dict[str, Any]:
    if not data.startswith(b"\x89PNG\r\n\x1a\n"):
        return {"validSig": False}
    pos = 8
    chunks: list[str] = []
    width = height = bit_depth = color_type = None
    while pos + 8 <= len(data):
        length = struct.unpack_from(">I", data, pos)[0]
        ctype = data[pos + 4 : pos + 8].decode("ascii", errors="replace")
        chunks.append(ctype)
        payload = data[pos + 8 : pos + 8 + length]
        if ctype == "IHDR" and len(payload) >= 13:
            width, height, bit_depth, color_type = struct.unpack_from(">IIBB", payload, 0)
        pos += 12 + length
    return {
        "validSig": True,
        "chunks": chunks,
        "width": width,
        "height": height,
        "bitDepth": bit_depth,
        "colorType": color_type,
        "hasIend": "IEND" in chunks,
        "hasActl": "acTL" in chunks,
        "hasIccp": "iCCP" in chunks,
        "hasAlpha": color_type in (4, 6),
    }


def inspect_webp_chunks(data: bytes) -> dict[str, Any]:
    if len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WEBP":
        return {"validSig": False}
    pos = 12
    chunks: list[str] = []
    while pos + 8 <= len(data):
        fourcc = data[pos : pos + 4].decode("ascii", errors="replace")
        size = struct.unpack_from("<I", data, pos + 4)[0]
        chunks.append(fourcc)
        pos += 8 + size + (size & 1)
    return {
        "validSig": True,
        "chunks": chunks,
        "animated": "ANIM" in chunks,
    }


def check_heic_encoder_available() -> bool:
    probe = Path(tempfile.gettempdir()) / "_compressit_heic_probe.heic"
    probe.unlink(missing_ok=True)
    rc = run_cmd(["magick", "-size", "16x16", "xc:red", str(probe)], quiet=True)
    ok = rc == 0 and probe.exists() and probe.stat().st_size > 0
    probe.unlink(missing_ok=True)
    return ok


def main() -> None:
    rng = np.random.default_rng(SEED)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    MANIFEST_PATH.parent.mkdir(parents=True, exist_ok=True)

    # Clear old generated files so reruns stay deterministic
    for p in OUT_DIR.iterdir():
        if p.is_file():
            p.unlink()

    p3_icc = make_display_p3_icc_bytes()
    # Sanity-check our generated Display P3 ICC profile parses cleanly in LittleCMS2
    p3_profile = ImageCms.getOpenProfile(io.BytesIO(p3_icc))
    p3_desc = ImageCms.getProfileDescription(p3_profile).strip()
    assert "Display P3" in p3_desc, f"unexpected ICC desc: {p3_desc!r}"

    # 1. photo-12mp.jpg (4000x3000) with camera + GPS EXIF
    arr_12mp = synthesize_photo_array(4000, 3000, rng)
    exif_cam_gps = build_exif_bytes(
        orientation=1,
        make="SyntheticCam",
        model="TestModel-X1",
        datetime_str="2026:06:30 12:00:00",
        artist="Synthetic Generator",
        copyright_str="CC0 Test Fixture",
        include_gps=True,
    )
    Image.fromarray(arr_12mp, mode="RGB").save(
        OUT_DIR / "photo-12mp.jpg", format="JPEG", quality=86, progressive=False, exif=exif_cam_gps
    )

    # 2. photo-48mp.jpg (8000x6000)
    arr_48mp = synthesize_photo_array(8000, 6000, rng)
    Image.fromarray(arr_48mp, mode="RGB").save(
        OUT_DIR / "photo-48mp.jpg", format="JPEG", quality=80, progressive=False
    )
    del arr_48mp

    # 3. photo-exif-rot6.jpg + exif-orient-1..8.jpg
    upright_card = make_upright_orientation_card(240, 160)
    upright_ref = np.asarray(upright_card, dtype=np.float32)
    for orient in range(1, 9):
        stored = inverse_exif_orient(upright_card, orient)
        out_p = OUT_DIR / f"exif-orient-{orient}.jpg"
        stored.save(out_p, format="JPEG", quality=95, progressive=False, exif=build_exif_bytes(orientation=orient))
        # Verify PIL exif_transpose recovers upright orientation accurately
        with Image.open(out_p) as reopened:
            transposed = ImageOps.exif_transpose(reopened)
            assert transposed.size == (240, 160), f"orient {orient} size mismatch: {transposed.size}"
            mae = float(np.mean(np.abs(np.asarray(transposed, dtype=np.float32) - upright_ref)))
            assert mae < 6.0, f"orient {orient} roundtrip MAE too high: {mae}"

    rot6_upright = make_upright_orientation_card(640, 480)
    inverse_exif_orient(rot6_upright, 6).save(
        OUT_DIR / "photo-exif-rot6.jpg", format="JPEG", quality=92, progressive=False, exif=build_exif_bytes(orientation=6)
    )

    # 4. photo-display-p3.png and photo-display-p3.jpg (wide-gamut Display P3 swatches + neutral ref)
    p3_img = Image.new("RGB", (600, 400), (20, 22, 26))
    dp3 = ImageDraw.Draw(p3_img)
    p3_swatches = [
        (255, 0, 0),      # P3 primary red (outside sRGB gamut)
        (220, 20, 20),    # Vivid P3 red (visibly shifts under sRGB conversion)
        (0, 255, 0),      # P3 primary green (outside sRGB gamut)
        (30, 220, 60),    # Vivid P3 green (visibly shifts under sRGB conversion)
        (255, 100, 50),   # Saturated P3 coral
        (180, 50, 150),   # Saturated P3 magenta
        (0, 190, 220),    # Vivid P3 cyan
        (128, 128, 128),  # Neutral gray anchor (invariant under Bradford D65->D50)
    ]
    for idx, col in enumerate(p3_swatches):
        gx, gy = idx % 4, idx // 4
        dp3.rectangle([gx * 150, gy * 200, (gx + 1) * 150 - 1, (gy + 1) * 200 - 1], fill=col)
    # Verify P3 -> sRGB conversion produces a real non-zero gamut transform delta
    srgb_prof = ImageCms.createProfile("sRGB")
    p3_to_srgb = ImageCms.profileToProfile(
        p3_img, ImageCms.getOpenProfile(io.BytesIO(p3_icc)), srgb_prof, outputMode="RGB"
    )
    p3_delta = float(np.mean(np.abs(np.asarray(p3_img, dtype=np.float32) - np.asarray(p3_to_srgb, dtype=np.float32))))
    assert p3_delta > 1.0, f"Display P3 profile produced near-zero transform delta: {p3_delta}"

    p3_img.save(OUT_DIR / "photo-display-p3.png", format="PNG", icc_profile=p3_icc)
    p3_img.save(OUT_DIR / "photo-display-p3.jpg", format="JPEG", quality=92, progressive=False, icc_profile=p3_icc)

    # 5. photo-progressive.jpg (SOF2)
    arr_small = synthesize_photo_array(800, 600, rng)
    Image.fromarray(arr_small, mode="RGB").save(
        OUT_DIR / "photo-progressive.jpg", format="JPEG", quality=85, progressive=True, optimize=True
    )

    # 6. photo-cmyk.jpg (real 4-channel CMYK JPEG)
    generate_cmyk_jpeg(OUT_DIR / "photo-cmyk.jpg")

    # 7. photo-gps-meta.jpg (EXIF + GPS + XMP + COM)
    with tempfile.NamedTemporaryFile(suffix=".jpg", delete=False) as tf:
        tmp_gps = Path(tf.name)
    try:
        Image.fromarray(arr_small, mode="RGB").save(
            tmp_gps, format="JPEG", quality=88, progressive=False, exif=exif_cam_gps
        )
        xmp_packet = (
            b"http://ns.adobe.com/xap/1.0/\x00"
            b'<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>'
            b'<x:xmpmeta xmlns:x="adobe:ns:meta/">'
            b'<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
            b'<rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/">'
            b"<dc:creator>compressit-synthetic-corpus</dc:creator>"
            b"</rdf:Description></rdf:RDF></x:xmpmeta>"
            b'<?xpacket end="w"?>'
        )
        com_payload = b"compressit synthetic metadata fixture (zero PII)"
        gps_bytes = inject_jpeg_app_markers(tmp_gps.read_bytes(), [(0xE1, xmp_packet), (0xFE, com_payload)])
        (OUT_DIR / "photo-gps-meta.jpg").write_bytes(gps_bytes)
    finally:
        tmp_gps.unlink(missing_ok=True)

    # 8. signature-shadowed.jpg
    generate_signature_shadowed(OUT_DIR / "signature-shadowed.jpg", rng)

    # 9. thumb-impression.jpg
    generate_thumb_impression(OUT_DIR / "thumb-impression.jpg", rng)

    # 10. marksheet-scan.png (with shaped Devanagari via Pango)
    deva_used = generate_marksheet_scan(OUT_DIR / "marksheet-scan.png", rng)

    # 11. screenshot-ui.png
    generate_screenshot_ui(OUT_DIR / "screenshot-ui.png")

    # 12. flat-graphic.png
    generate_flat_graphic(OUT_DIR / "flat-graphic.png")

    # 13. transparent-logo.png
    generate_transparent_logo(OUT_DIR / "transparent-logo.png")

    # 14. png-16bit.png
    generate_png_16bit(OUT_DIR / "png-16bit.png")

    # 15 & 16. animated.apng + animated.webp
    generate_animations(OUT_DIR / "animated.apng", OUT_DIR / "animated.webp")

    # 17. small-clean-sig.png
    generate_small_clean_sig(OUT_DIR / "small-clean-sig.png")

    # 18. HEIC check (honest: no local libheif/heif-enc; magic-byte test buffer only)
    heic_encode_ok = check_heic_encoder_available()
    ftyp_payload = b"ftyp" + b"heic" + struct.pack(">I", 0) + b"mif1heicheix"
    fake_heic = struct.pack(">I", 4 + len(ftyp_payload)) + ftyp_payload
    (OUT_DIR / "fake-heic-renamed.jpg").write_bytes(fake_heic)

    # 19. Edge / hostile files
    # bomb-dims.png (< 1 KB header claiming 30000x30000 px)
    bomb_ihdr = struct.pack(">IIBBBBB", 30000, 30000, 8, 2, 0, 0, 0)
    bomb_png = (
        b"\x89PNG\r\n\x1a\n"
        + png_chunk(b"IHDR", bomb_ihdr)
        + png_chunk(b"IDAT", zlib.compress(b"\x00"))
        + png_chunk(b"IEND", b"")
    )
    assert len(bomb_png) < 1024
    (OUT_DIR / "bomb-dims.png").write_bytes(bomb_png)

    (OUT_DIR / "zero-byte.jpg").write_bytes(b"")

    clean_small_jpg = (OUT_DIR / "exif-orient-1.jpg").read_bytes()
    trunc_jpg = clean_small_jpg[: len(clean_small_jpg) // 2]
    assert not trunc_jpg.endswith(b"\xff\xd9")
    (OUT_DIR / "truncated.jpg").write_bytes(trunc_jpg)

    clean_png = (OUT_DIR / "small-clean-sig.png").read_bytes()
    trunc_png = clean_png[: len(clean_png) // 2]
    assert b"IEND" not in trunc_png
    (OUT_DIR / "truncated.png").write_bytes(trunc_png)

    corrupt_bytes = rng.integers(0, 256, size=2048, dtype=np.uint8).tobytes()
    if corrupt_bytes.startswith(b"\xff\xd8"):
        corrupt_bytes = b"\x00\x11" + corrupt_bytes[2:]
    (OUT_DIR / "corrupt-random.jpg").write_bytes(corrupt_bytes)

    shutil.copyfile(OUT_DIR / "flat-graphic.png", OUT_DIR / "png-renamed-as.jpg")

    hindi_filename = "आवेदन_फ़ोटो_बहुत_लंबा_नाम_2026.jpg"
    Image.fromarray(arr_small[:300, :260], mode="RGB").save(
        OUT_DIR / hindi_filename, format="JPEG", quality=85, progressive=False
    )

    (OUT_DIR / "pdf-unlocked.pdf").write_bytes(generate_pdf_bytes(encrypted=False))
    (OUT_DIR / "pdf-locked.pdf").write_bytes(generate_pdf_bytes(encrypted=True))

    # 20. Batch-14 clean small varied images (+ corrupt-random.jpg = 15-file batch test)
    batch_clean = generate_batch_images(rng)

    # Verify every generated file and assemble manifest.json
    roles: dict[str, tuple[str, list[str]]] = {
        "photo-12mp.jpg": ("realistic-photo-12mp", ["photo", "exif", "gps", "baseline-jpeg"]),
        "photo-48mp.jpg": ("canvas-cap-48mp", ["photo", "over-canvas-cap", "48mp"]),
        "photo-exif-rot6.jpg": ("exif-orientation-6-photo", ["exif", "orientation-6", "swap-dims"]),
        "photo-display-p3.png": ("wide-gamut-p3-png", ["icc", "display-p3", "png"]),
        "photo-display-p3.jpg": ("wide-gamut-p3-jpeg", ["icc", "display-p3", "baseline-jpeg"]),
        "photo-progressive.jpg": ("progressive-jpeg", ["progressive", "sof2", "warn"]),
        "photo-cmyk.jpg": ("cmyk-jpeg", ["cmyk", "4-channel", "warn"]),
        "photo-gps-meta.jpg": ("metadata-rich-jpeg", ["exif", "gps", "xmp", "com", "strip-test"]),
        "signature-shadowed.jpg": ("signature-cleanup-shadowed", ["signature", "shadowed", "skewed", "specks"]),
        "thumb-impression.jpg": ("thumb-impression-ridges", ["thumb", "no-binarize", "ridge-detail"]),
        "marksheet-scan.png": ("document-marksheet-scan", ["document", "table", "devanagari" if deva_used else "latin-only", "shadowed"]),
        "screenshot-ui.png": ("screenshot-ui", ["screenshot", "thin-text", "flat-neutral"]),
        "flat-graphic.png": ("flat-graphic-quant-bench", ["flat-graphic", "quantize-bench", "few-colors"]),
        "transparent-logo.png": ("transparent-rgba-logo", ["rgba", "alpha", "semi-transparent"]),
        "png-16bit.png": ("png-16bit-rgb", ["16-bit", "png", "high-precision"]),
        "animated.apng": ("animated-apng", ["animated", "apng", "actl", "warn"]),
        "animated.webp": ("animated-webp", ["animated", "webp", "anim-chunk", "warn"]),
        "small-clean-sig.png": ("small-clean-signature", ["signature", "clean", "resize-140x60"]),
        "fake-heic-renamed.jpg": ("magic-byte-heic-mismatch", ["magic-only", "heic-ftyp", "extension-mismatch"]),
        "bomb-dims.png": ("header-bomb-guard", ["hostile", "bomb-dims", "30000x30000", "header-only"]),
        "zero-byte.jpg": ("zero-byte-file", ["hostile", "zero-byte"]),
        "truncated.jpg": ("truncated-jpeg", ["hostile", "truncated", "no-eoi"]),
        "truncated.png": ("truncated-png", ["hostile", "truncated", "no-iend"]),
        "corrupt-random.jpg": ("corrupt-random-bytes", ["hostile", "corrupt"]),
        "png-renamed-as.jpg": ("extension-mismatch-png-as-jpg", ["mismatch", "png-magic", "jpg-ext"]),
        hindi_filename: ("risky-filename-devanagari-long", ["unicode-filename", "devanagari", "long-name"]),
        "pdf-unlocked.pdf": ("pdf-unlocked-check", ["pdf", "unlocked"]),
        "pdf-locked.pdf": ("pdf-encrypted-check", ["pdf", "encrypted", "locked"]),
    }
    for i in range(1, 9):
        roles[f"exif-orient-{i}.jpg"] = (f"exif-orientation-{i}", ["exif", f"orientation-{i}", "pixel-verify"])
    for bname in batch_clean:
        roles[bname] = ("batch-clean-item", ["batch-15", "clean", "baseline-jpeg"])

    fixtures: list[dict[str, Any]] = []
    for path in sorted(OUT_DIR.iterdir(), key=lambda p: p.name):
        if not path.is_file():
            continue
        raw = path.read_bytes()
        size = len(raw)
        name = path.name
        role, flags = roles[name]
        entry: dict[str, Any] = {
            "filename": name,
            "path": f"tests/fixtures/generated/{name}",
            "role": role,
            "bytes": size,
            "sha256": sha256_file(path),
            "width": None,
            "height": None,
            "format": "unknown",
            "flags": list(flags),
        }

        if name == "fake-heic-renamed.jpg":
            entry["format"] = "heic-ftyp-stub"
            entry["syntheticMagicOnly"] = True
            entry["expectedMagic"] = "heic"
            entry["note"] = "Header-only ISO BMFF ftyp(heic/mif1) buffer for magic-byte mismatch tests; not decodable HEIC."
        elif name == "bomb-dims.png":
            info = inspect_png_chunks(raw)
            entry["format"] = "png"
            entry["width"] = info["width"]
            entry["height"] = info["height"]
            entry["bitDepth"] = info["bitDepth"]
            entry["headerOnlyBomb"] = True
            entry["chunks"] = info["chunks"]
        elif name == "zero-byte.jpg":
            entry["format"] = "empty"
        elif name == "corrupt-random.jpg":
            entry["format"] = "corrupt"
        elif name == "truncated.jpg":
            info = inspect_jpeg_markers(raw)
            entry["format"] = "jpeg"
            entry["jpeg"] = info
            assert not info["hasEoi"], "truncated.jpg unexpectedly has EOI"
        elif name == "truncated.png":
            info = inspect_png_chunks(raw)
            entry["format"] = "png"
            entry["width"] = info["width"]
            entry["height"] = info["height"]
            entry["png"] = info
            assert not info["hasIend"], "truncated.png unexpectedly has IEND"
        elif name.endswith(".pdf"):
            entry["format"] = "pdf"
            entry["encrypted"] = b"/Encrypt" in raw
            assert entry["encrypted"] == (name == "pdf-locked.pdf")
        elif raw.startswith(b"\x89PNG\r\n\x1a\n"):
            info = inspect_png_chunks(raw)
            entry["format"] = "apng" if info["hasActl"] else "png"
            entry["width"] = info["width"]
            entry["height"] = info["height"]
            entry["bitDepth"] = info["bitDepth"]
            entry["colorType"] = info["colorType"]
            entry["hasAlpha"] = info["hasAlpha"]
            entry["hasIcc"] = info["hasIccp"]
            entry["animated"] = info["hasActl"]
            if name == "png-16bit.png":
                assert info["bitDepth"] == 16
            if name == "animated.apng":
                assert info["hasActl"]
            if name == "transparent-logo.png":
                alpha = np.asarray(Image.open(path).convert("RGBA"))[..., 3]
                entry["alphaStats"] = {
                    "min": int(alpha.min()),
                    "max": int(alpha.max()),
                    "semiTransparentPixels": int(np.sum((alpha > 0) & (alpha < 255))),
                }
                assert entry["alphaStats"]["semiTransparentPixels"] > 0
            if name == "photo-display-p3.png":
                assert info["hasIccp"]
                entry["iccDescription"] = p3_desc
                entry["p3ToSrgbMeanDelta"] = round(p3_delta, 2)
        elif raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
            info = inspect_webp_chunks(raw)
            entry["format"] = "webp"
            entry["animated"] = info["animated"]
            entry["chunks"] = info["chunks"]
            with Image.open(path) as im:
                entry["width"], entry["height"] = im.size
            assert info["animated"]
        elif raw.startswith(b"\xff\xd8"):
            info = inspect_jpeg_markers(raw)
            entry["format"] = "jpeg"
            entry["jpeg"] = info
            with Image.open(path) as im:
                entry["width"], entry["height"] = im.size
                entry["mode"] = im.mode
                ex = im.getexif()
                if 0x0112 in ex:
                    entry["exifOrientation"] = int(ex[0x0112])
                if 0x8825 in ex:
                    entry["hasGpsIfd"] = True
            if name == "photo-cmyk.jpg":
                assert entry["mode"] == "CMYK" and info["sofComponents"] == 4
            if name == "photo-progressive.jpg":
                assert info["progressive"]
            if name == "photo-display-p3.jpg":
                assert info["hasIcc"]
                entry["iccDescription"] = p3_desc
                entry["p3ToSrgbMeanDelta"] = round(p3_delta, 2)
            if name == "photo-gps-meta.jpg":
                assert info["hasExif"] and info["hasXmp"] and info["hasCom"] and entry.get("hasGpsIfd")
            if name == "photo-12mp.jpg":
                assert (entry["width"], entry["height"]) == (4000, 3000) and entry.get("hasGpsIfd")
            if name == "photo-48mp.jpg":
                assert (entry["width"], entry["height"]) == (8000, 6000)

        fixtures.append(entry)

    manifest: dict[str, Any] = {
        "schemaVersion": 1,
        "seed": SEED,
        "syntheticOnly": True,
        "zeroPii": True,
        "generator": "scripts/generate-corpus.py",
        "capabilities": {
            "heicEncodeAvailable": heic_encode_ok,
            "heicNote": (
                "No libheif/heif-enc encoder available locally; ImageMagick lacks coders/heic.la and ffmpeg has no HEIC muxer. "
                "fake-heic-renamed.jpg is a header-only ftyp(heic/mif1) buffer for magic-byte mismatch tests (syntheticMagicOnly: true)."
                if not heic_encode_ok
                else "Real HEIC encoding available."
            ),
            "devanagariFontAvailable": deva_used,
            "devanagariFont": "Noto Sans Devanagari (shaped via ImageMagick Pango)" if deva_used else None,
            "displayP3IccSource": "Procedurally constructed ICC v2.4 RGB Matrix/TRC Display P3 (Bradford D65->D50)",
        },
        "batch15": {
            "description": "14 clean varied JPEG files + 1 corrupt file (corrupt-random.jpg) for partial-batch resilience tests.",
            "cleanFiles": batch_clean,
            "corruptFile": "corrupt-random.jpg",
            "expectedCompleted": 14,
            "expectedFailed": 1,
        },
        "fixtureCount": len(fixtures),
        "fixtures": fixtures,
    }

    MANIFEST_PATH.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Generated {len(fixtures)} fixtures in {OUT_DIR}")
    print(f"Wrote manifest to {MANIFEST_PATH}")
    print(f"HEIC encode available: {heic_encode_ok}")
    print(f"Devanagari Pango shaping used: {deva_used}")
    print(f"Display P3 -> sRGB mean RGB delta: {p3_delta:.2f}")


if __name__ == "__main__":
    main()
