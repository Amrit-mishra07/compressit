#!/usr/bin/env python3
"""Deterministic synthetic asset & CMS signing helper for CompressIt PDF corpus.

Subcommands:
  assets <out_dir>
      Run with a Python that has Pillow + numpy (e.g. ~/miniconda3/envs/ml_lab/bin/python).
      Generates 100% synthetic/procedural images (zero PII) into <out_dir>:
        - photo-1.jpg .. photo-4.jpg  (1280x960 procedural high-detail photos)
        - logo.png                    (256x256 geometric badge logo, reused on 4 pages)
        - smask-rgba.png              (512x512 RGB pattern + soft alpha ramp)
        - scan-01.jpg .. scan-12.jpg  (1240x1754 shadowed synthetic marksheet pages)
        - ocr-01.jpg, ocr-02.jpg      (1240x1754 shadowed synthetic pages + ocr-meta.json)
        - gray-flate.bin              (512x512 raw 8-bit grayscale bytes + zlib stream)

  sign <content_bin_path> <der_out_path> <cert_pem_out_path>
      Run with a Python that has cryptography (e.g. /usr/bin/python3).
      Generates a deterministic RSA-2048 self-signed certificate
      (CN=compressit-test-fixture) and signs <content_bin_path> as a
      PKCS#7/CMS detached DER signature (NoAttributes for reproducibility).
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import random
import struct
import sys
import zlib
from datetime import datetime, timezone

SEED = 20261222


def _seeded_rng(tag: str) -> random.Random:
    digest = hashlib.sha256(f"{SEED}:{tag}".encode("utf-8")).digest()
    return random.Random(int.from_bytes(digest[:8], "big"))


def _np_rng(tag: str):
    import numpy as np

    digest = hashlib.sha256(f"{SEED}:{tag}".encode("utf-8")).digest()
    seed = int.from_bytes(digest[:4], "big")
    return np.random.default_rng(seed)


def _find_sans_font(size: int):
    from PIL import ImageFont

    candidates = [
        "/usr/share/fonts/noto/NotoSans-Regular.ttf",
        "/usr/share/fonts/TTF/DejaVuSans.ttf",
        "/usr/share/fonts/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/liberation/LiberationSans-Regular.ttf",
    ]
    for path in candidates:
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def _find_bold_font(size: int):
    from PIL import ImageFont

    candidates = [
        "/usr/share/fonts/noto/NotoSans-Bold.ttf",
        "/usr/share/fonts/TTF/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/liberation/LiberationSans-Bold.ttf",
    ]
    for path in candidates:
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return _find_sans_font(size)


def _make_photo(idx: int, width: int = 1280, height: int = 960):
    import numpy as np
    from PIL import Image, ImageDraw, ImageFilter

    rng = _np_rng(f"photo-{idx}")
    prng = _seeded_rng(f"photo-draw-{idx}")

    yy, xx = np.mgrid[0:height, 0:width].astype(np.float32)
    nx = xx / width
    ny = yy / height

    palettes = [
        # Sunset coastal ridges
        ((24, 38, 82), (218, 112, 74), (245, 206, 128), (32, 68, 88)),
        # Emerald alpine valley
        ((38, 86, 128), (146, 200, 212), (48, 108, 72), (18, 52, 46)),
        # Warm architectural dusk
        ((46, 36, 68), (168, 88, 96), (235, 178, 108), (52, 42, 38)),
        # Vivid botanical bokeh
        ((28, 74, 62), (96, 152, 92), (214, 184, 86), (24, 52, 48)),
    ]
    c0, c1, c2, c3 = palettes[idx % len(palettes)]

    rgb = np.zeros((height, width, 3), dtype=np.float32)
    t_sky = np.clip(ny * 1.45, 0.0, 1.0)
    for ch in range(3):
        sky = c0[ch] * (1.0 - t_sky) + c1[ch] * t_sky
        sun = np.exp(-(((nx - (0.28 + 0.14 * idx)) ** 2) / 0.055 + ((ny - 0.36) ** 2) / 0.04))
        rgb[:, :, ch] = sky * (1.0 - 0.65 * sun) + c2[ch] * (0.65 * sun)

    # Multi-frequency textured ridges / depth bands + fine photographic grain
    for layer in range(4):
        phase = float(prng.uniform(0, math.tau))
        freq = 1.6 + layer * 1.35 + idx * 0.25
        base = 0.50 + layer * 0.115
        amp = 0.065 - layer * 0.009
        ridge = (
            base
            + amp * np.sin(nx * math.tau * freq + phase)
            + (amp * 0.45) * np.sin(nx * math.tau * (freq * 2.7) + phase * 1.9)
            + (amp * 0.22) * np.cos(nx * math.tau * (freq * 5.9) - phase * 0.7)
        )
        mask = ny >= ridge
        shade = 0.32 + 0.18 * (3 - layer)
        detail = 0.5 + 0.5 * np.sin((xx * (0.04 + layer * 0.025)) + (yy * 0.015) + phase)
        for ch in range(3):
            layer_col = c3[ch] * shade + c1[ch] * (0.14 * (1.0 - layer / 4.0)) + 26.0 * detail
            rgb[:, :, ch] = np.where(mask, layer_col, rgb[:, :, ch])

    # Fine isotropic sensor/foliage texture so JPEG files are genuinely photo-heavy (>100 KB each)
    fine_noise = rng.normal(0.0, 9.5, (height, width, 3)).astype(np.float32)
    wave_tex = (
        10.0 * np.sin(xx * 0.17 + yy * 0.11 + idx) * np.cos(xx * 0.09 - yy * 0.19)
    )[:, :, None]
    rgb = np.clip(rgb + fine_noise + wave_tex, 0, 255).astype(np.uint8)
    img = Image.fromarray(rgb, mode="RGB")

    # Add crisp bokeh / architectural elements
    overlay = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    od = ImageDraw.Draw(overlay)
    for _ in range(55):
        cx = prng.randint(0, width)
        cy = prng.randint(0, height)
        r = prng.randint(14, 72)
        col = (
            prng.randint(140, 255),
            prng.randint(120, 240),
            prng.randint(90, 225),
            prng.randint(18, 60),
        )
        od.ellipse((cx - r, cy - r, cx + r, cy + r), fill=col)

    overlay = overlay.filter(ImageFilter.GaussianBlur(radius=3.5))
    img = Image.alpha_composite(img.convert("RGBA"), overlay).convert("RGB")

    draw = ImageDraw.Draw(img)
    if idx % 2 == 0:
        # Subtle bridge / perspective trusses for sharp high-frequency edges
        horizon = int(height * 0.62)
        for gx in range(40, width, 48):
            draw.line((gx, horizon, int(width * 0.5 + (gx - width * 0.5) * 1.9), height), fill=(25, 32, 42), width=2)
        for gy in range(horizon, height, 36):
            draw.line((0, gy, width, gy), fill=(40, 48, 58), width=1)
    else:
        # Crisp synthetic foreground leaf/branch arcs
        for _ in range(36):
            x0 = prng.randint(0, width - 80)
            y0 = prng.randint(int(height * 0.4), height - 40)
            dx = prng.randint(40, 180)
            dy = prng.randint(25, 110)
            c = (prng.randint(18, 64), prng.randint(60, 140), prng.randint(36, 92))
            draw.polygon(
                [(x0, y0), (x0 + dx // 2, y0 - dy // 2), (x0 + dx, y0), (x0 + dx // 2, y0 + dy // 3)],
                fill=c,
            )

    return img


def _make_logo():
    from PIL import Image, ImageDraw

    size = 256
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((12, 12, size - 12, size - 12), radius=48, fill=(24, 92, 138, 255), outline=(255, 255, 255, 255), width=8)
    d.ellipse((54, 54, size - 54, size - 54), fill=(238, 168, 52, 255))
    d.polygon([(128, 72), (178, 152), (78, 152)], fill=(20, 62, 92, 255))
    d.rectangle((96, 152, 160, 178), fill=(255, 255, 255, 255))
    return img.convert("RGB")


def _make_smask_rgba():
    import numpy as np
    from PIL import Image

    size = 512
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    cx = (xx - size * 0.5) / (size * 0.5)
    cy = (yy - size * 0.5) / (size * 0.5)
    r = np.sqrt(cx * cx + cy * cy)
    angle = np.arctan2(cy, cx)

    # Vivid RGB geometric swirl
    red = 128.0 + 115.0 * np.sin(cx * 7.5 + np.cos(cy * 6.0))
    green = 128.0 + 115.0 * np.cos(r * 10.0 - angle * 3.0)
    blue = 128.0 + 115.0 * np.sin(cy * 8.5 + angle * 2.0)

    # Smooth feathered star/badge soft mask (0 outside, 255 core, mid-ramp edges)
    star_radius = 0.72 + 0.14 * np.cos(angle * 6.0)
    alpha = np.clip((star_radius - r) / 0.36, 0.0, 1.0)
    # Soft circular inner punch for extra mid-alpha gradients
    ring = np.where((r > 0.16) & (r < 0.28), 0.55, 1.0)
    alpha = np.clip(alpha * ring * 255.0, 0, 255)

    rgba = np.stack([red, green, blue, alpha], axis=-1)
    rgba = np.clip(rgba, 0, 255).astype(np.uint8)
    return Image.fromarray(rgba, mode="RGBA")


def _make_shadowed_paper(page_idx: int, width: int = 1240, height: int = 1754):
    import numpy as np

    rng = _np_rng(f"paper-{page_idx}")
    yy, xx = np.mgrid[0:height, 0:width].astype(np.float32)
    nx = xx / width
    ny = yy / height

    # Rotate shadow axis per page so each scan looks naturally photographed
    theta = (page_idx * 0.55) + 0.4
    grad = (nx - 0.5) * math.cos(theta) + (ny - 0.5) * math.sin(theta)
    shadow = np.clip(0.96 - 0.24 * (grad + 0.55), 0.64, 1.0)
    # Add soft diagonal phone shadow band
    band_center = 0.35 + ((page_idx * 0.17) % 0.45)
    band = 1.0 - 0.14 * np.exp(-(((nx * 0.8 + ny * 0.5) - band_center) ** 2) / 0.045)
    # Subtle paper grain
    grain = rng.normal(0.0, 3.6, (height, width)).astype(np.float32)
    fiber = 2.2 * np.sin(xx * 0.09 + page_idx) * np.cos(yy * 0.07 - page_idx)

    base_r = (242.0 * shadow * band) + grain + fiber
    base_g = (239.0 * shadow * band) + grain + fiber
    base_b = (229.0 * shadow * band) + grain + fiber
    arr = np.stack([base_r, base_g, base_b], axis=-1)
    return np.clip(arr, 0, 255).astype(np.uint8)


def _make_scan_page(page_idx: int, width: int = 1240, height: int = 1754):
    import numpy as np
    from PIL import Image, ImageDraw, ImageFilter

    prng = _seeded_rng(f"scan-page-{page_idx}")
    paper = Image.fromarray(_make_shadowed_paper(page_idx, width, height), mode="RGB")
    ink = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    d = ImageDraw.Draw(ink)

    f_title = _find_bold_font(38)
    f_sub = _find_bold_font(26)
    f_body = _find_sans_font(23)
    f_small = _find_sans_font(19)

    dark = (26, 28, 34, 232)
    mid = (44, 48, 56, 215)
    rule = (40, 44, 52, 195)

    # Outer frame
    d.rectangle((72, 72, width - 72, height - 88), outline=rule, width=3)
    d.rectangle((84, 84, width - 84, 210), outline=rule, width=2)
    d.text((112, 102), f"SYNTHETIC ASSESSMENT RECORD — SHEET {page_idx + 1:02d}/12", fill=dark, font=f_title)
    d.text((112, 156), f"BATCH ID: CMP-2026-SYNTH-{page_idx + 1:03d}    |    DEMO DATA (ZERO PII)", fill=mid, font=f_sub)

    # Metadata box
    y = 240
    d.rectangle((84, y, width - 84, y + 128), outline=rule, width=2)
    d.text((108, y + 20), f"Candidate Code:   TEST-CAND-{1000 + page_idx * 7}", fill=dark, font=f_body)
    d.text((660, y + 20), f"Center Code:   CTR-{200 + (page_idx % 5)}", fill=dark, font=f_body)
    d.text((108, y + 66), "Program:          B.Sc. Applied Systems (Synthetic Corpus)", fill=dark, font=f_body)
    d.text((660, y + 66), f"Session:       2026-Q{(page_idx % 4) + 1}", fill=dark, font=f_body)

    # Marksheet table
    y = 408
    col_x = [84, 250, 720, 880, 1030, width - 84]
    row_h = 62
    headers = ["CODE", "SUBJECT TITLE (SYNTHETIC)", "MAX", "SCORE", "GRADE"]
    d.rectangle((col_x[0], y, col_x[-1], y + row_h), fill=(212, 212, 206, 110), outline=rule, width=2)
    for ci, h in enumerate(headers):
        d.text((col_x[ci] + 14, y + 18), h, fill=dark, font=f_sub)
    y += row_h

    subjects = [
        "Linear Signals & Transforms",
        "Structured Document Encoding",
        "Discrete Optimization Methods",
        "Colorimetry & Perceptual Models",
        "Numerical Analysis Laboratory",
        "Cryptography Foundations",
        "Lossless Entropy Coding",
        "Raster Sampling & Filtering",
        "Systems Verification Testing",
        "Archival Standards & Metadata",
    ]
    total_score = 0
    for r_idx, subj in enumerate(subjects):
        score = prng.randint(68, 98)
        total_score += score
        grade = "A+" if score >= 90 else ("A" if score >= 82 else "B+")
        d.rectangle((col_x[0], y, col_x[-1], y + row_h), outline=rule, width=2)
        for cx in col_x[1:-1]:
            d.line((cx, y, cx, y + row_h), fill=rule, width=2)
        d.text((col_x[0] + 14, y + 19), f"SY-{101 + r_idx + page_idx * 10}", fill=dark, font=f_body)
        d.text((col_x[1] + 14, y + 19), subj, fill=dark, font=f_body)
        d.text((col_x[2] + 28, y + 19), "100", fill=dark, font=f_body)
        d.text((col_x[3] + 28, y + 19), f"{score}", fill=dark, font=f_body)
        d.text((col_x[4] + 28, y + 19), grade, fill=dark, font=f_body)
        y += row_h

    # Summary row
    d.rectangle((col_x[0], y, col_x[-1], y + row_h), fill=(212, 212, 206, 95), outline=rule, width=2)
    d.text((col_x[1] + 14, y + 18), "AGGREGATE TOTAL (SYNTHETIC)", fill=dark, font=f_sub)
    d.text((col_x[2] + 22, y + 18), "1000", fill=dark, font=f_sub)
    d.text((col_x[3] + 22, y + 18), f"{total_score}", fill=dark, font=f_sub)
    d.text((col_x[4] + 20, y + 18), "PASS", fill=dark, font=f_sub)
    y += row_h + 44

    # Synthetic remarks & dense body lines for realistic scan ink coverage
    d.text((108, y), "VERIFICATION NOTES:", fill=dark, font=f_sub)
    y += 42
    notes = [
        f"This sheet ({page_idx + 1} of 12) is procedurally generated to simulate uneven smartphone",
        "illumination across printed text, thin borders, and ruled tables for MRC evaluation.",
        "No personal information is represented anywhere inside this test fixture document.",
        f"Checksum Token: SYNTH-{page_idx + 1:02d}-{total_score:04d}-VERIFIED-OK",
    ]
    for line in notes:
        d.text((108, y), line, fill=mid, font=f_body)
        y += 38

    # Subtle monochrome stamp circle
    scx, scy, sr = width - 250, height - 290, 92
    d.ellipse((scx - sr, scy - sr, scx + sr, scy + sr), outline=(42, 58, 92, 165), width=5)
    d.ellipse((scx - sr + 14, scy - sr + 14, scx + sr - 14, scy + sr - 14), outline=(42, 58, 92, 140), width=2)
    d.text((scx - 56, scy - 24), "SYNTHETIC", fill=(42, 58, 92, 175), font=f_small)
    d.text((scx - 42, scy + 4), "TEST OK", fill=(42, 58, 92, 175), font=f_small)

    # Footer
    d.line((84, height - 148, width - 84, height - 148), fill=rule, width=2)
    d.text((108, height - 130), f"CompressIt Stage 2 Synthetic Scan Corpus  |  Page {page_idx + 1} of 12", fill=mid, font=f_small)

    # Slight optical blur + mild rotation to look scanned
    ink = ink.filter(ImageFilter.GaussianBlur(radius=0.35))
    angle = (-0.65 + (page_idx % 5) * 0.32)
    composed = Image.alpha_composite(paper.convert("RGBA"), ink).convert("RGB")
    if abs(angle) > 0.05:
        avg_bg = tuple(int(v) for v in np.mean(np.asarray(paper)[0:16, 0:16], axis=(0, 1)))
        composed = composed.rotate(angle, resample=Image.Resampling.BICUBIC, fillcolor=avg_bg)
    return composed


def _make_ocr_page(page_idx: int, width: int = 1240, height: int = 1754):
    from PIL import Image, ImageDraw

    paper = Image.fromarray(_make_shadowed_paper(page_idx + 20, width, height), mode="RGB")
    d = ImageDraw.Draw(paper)

    f_title = _find_bold_font(40)
    f_body = _find_sans_font(28)

    lines_spec = [
        (f"SYNTHETIC OCR SCAN DOCUMENT - PAGE {page_idx + 1}", 96, 120, 40, True),
        (f"Reference Code: OCR-TEST-2026-{page_idx + 1:02d}", 96, 210, 28, False),
        ("This page carries a scanned raster background with", 96, 300, 28, False),
        ("an invisible PDF text layer rendered using mode 3 Tr.", 96, 355, 28, False),
        ("Engine 4 MRC compression must preserve searchable OCR", 96, 440, 28, False),
        ("text intact while shrinking background illumination.", 96, 495, 28, False),
        (f"Control Token: ALPHA-BETA-{100 + page_idx * 17}-OK", 96, 595, 28, True),
        ("Table Summary: Item A = 42, Item B = 84, Total = 126", 96, 680, 28, False),
        ("Zero real personal information appears in this file.", 96, 765, 28, False),
    ]

    d.rectangle((72, 72, width - 72, height - 88), outline=(38, 42, 48), width=3)
    d.line((96, 180, width - 96, 180), fill=(38, 42, 48), width=2)

    meta_lines = []
    for text, x_px, y_px, font_px, is_bold in lines_spec:
        font = f_title if (is_bold and font_px >= 36) else (_find_bold_font(font_px) if is_bold else f_body)
        d.text((x_px, y_px), text, fill=(24, 26, 30), font=font)
        meta_lines.append({"text": text, "xPx": x_px, "yTopPx": y_px, "fontSizePx": font_px})

    return paper, {"width": width, "height": height, "lines": meta_lines}


def _make_gray_flate_bytes(size: int = 512) -> tuple[bytes, bytes]:
    import numpy as np

    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    nx = xx / size
    ny = yy / size
    r = np.sqrt((nx - 0.5) ** 2 + (ny - 0.5) ** 2)
    radial = 128.0 + 110.0 * np.cos(r * 28.0) * np.exp(-r * 1.4)
    ramp = nx * 90.0 + ny * 60.0 - 75.0
    checker = (((xx // 32) + (yy // 32)) % 2) * 38.0
    corner_mask = ((nx < 0.28) & (ny < 0.28)).astype(np.float32)
    gray = radial * (1.0 - corner_mask) + (40.0 + checker * 4.5) * corner_mask + ramp * 0.35
    raw = np.clip(gray, 0, 255).astype(np.uint8).tobytes()
    return raw, zlib.compress(raw, level=9)


def cmd_assets(out_dir: str) -> None:
    # Import PngImagePlugin explicitly (ml_lab's JpegImagePlugin fails due to missing _posixsubprocess).
    from PIL import PngImagePlugin  # noqa: F401

    os.makedirs(out_dir, exist_ok=True)
    # 4 distinct high-res synthetic photos saved as PNG; caller encodes JPEG via ImageMagick.
    for i in range(4):
        photo = _make_photo(i)
        photo.save(os.path.join(out_dir, f"photo-{i + 1}.png"), format="PNG")

    # 1 shared logo image XObject
    logo = _make_logo()
    logo.save(os.path.join(out_dir, "logo.png"), format="PNG")

    # 1 RGBA PNG (pdf-lib splits into RGB + 8-bit grayscale /SMask)
    smask = _make_smask_rgba()
    smask.save(os.path.join(out_dir, "smask-rgba.png"), format="PNG")

    # 12 shadowed synthetic marksheet scan pages
    for i in range(12):
        scan = _make_scan_page(i)
        scan.save(os.path.join(out_dir, f"scan-{i + 1:02d}.png"), format="PNG")

    # 2 OCR scan pages + aligned line coordinates
    ocr_meta = []
    for i in range(2):
        ocr_img, meta = _make_ocr_page(i)
        ocr_img.save(os.path.join(out_dir, f"ocr-{i + 1:02d}.png"), format="PNG")
        ocr_meta.append(meta)
    with open(os.path.join(out_dir, "ocr-meta.json"), "w", encoding="utf-8") as fh:
        json.dump(ocr_meta, fh, indent=2)

    # 8-bit DeviceGray FlateDecode image bytes
    _raw, compressed = _make_gray_flate_bytes(512)
    with open(os.path.join(out_dir, "gray-flate.zlib"), "wb") as fh:
        fh.write(compressed)

    print(json.dumps({"ok": True, "outDir": out_dir}))


# --- Deterministic RSA-2048 prime generation for reproducible signed-pdf.pdf ---

_SMALL_PRIMES = [
    3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53, 59, 61, 67, 71, 73,
    79, 83, 89, 97, 101, 103, 107, 109, 113, 127, 131, 137, 139, 149, 151, 157,
    163, 167, 173, 179, 181, 191, 193, 197, 199, 211, 223, 227, 229, 233, 239,
    241, 251, 257, 263, 269, 271, 277, 281, 283, 293, 307, 311, 313, 317, 331,
]


def _is_probable_prime(n: int, rng: random.Random, rounds: int = 24) -> bool:
    if n < 2:
        return False
    for p in _SMALL_PRIMES:
        if n == p:
            return True
        if n % p == 0:
            return False
    d = n - 1
    s = 0
    while d % 2 == 0:
        d //= 2
        s += 1
    for _ in range(rounds):
        a = rng.randrange(2, n - 1)
        x = pow(a, d, n)
        if x == 1 or x == n - 1:
            continue
        for _ in range(s - 1):
            x = (x * x) % n
            if x == n - 1:
                break
        else:
            return False
    return True


def _next_prime(bits: int, e: int, tag: str) -> int:
    rng = _seeded_rng(tag)
    candidate = rng.getrandbits(bits) | (1 << (bits - 1)) | (1 << (bits - 2)) | 1
    while True:
        if math.gcd(candidate - 1, e) == 1 and _is_probable_prime(candidate, rng):
            return candidate
        candidate += 2


def cmd_sign(content_path: str, der_out_path: str, cert_pem_out_path: str) -> None:
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.hazmat.primitives.serialization import pkcs7
    from cryptography.x509.oid import NameOID

    e = 65537
    p = _next_prime(1024, e, "rsa-sig-p")
    q = _next_prime(1024, e, "rsa-sig-q")
    if p < q:
        p, q = q, p
    n = p * q
    phi = (p - 1) * (q - 1)
    d = pow(e, -1, phi)
    dmp1 = d % (p - 1)
    dmq1 = d % (q - 1)
    iqmp = pow(q, -1, p)

    pub_nums = rsa.RSAPublicNumbers(e=e, n=n)
    priv_nums = rsa.RSAPrivateNumbers(p=p, q=q, d=d, dmp1=dmp1, dmq1=dmq1, iqmp=iqmp, public_numbers=pub_nums)
    private_key = priv_nums.private_key()

    subject = issuer = x509.Name([
        x509.NameAttribute(NameOID.COMMON_NAME, "compressit-test-fixture"),
        x509.NameAttribute(NameOID.ORGANIZATION_NAME, "CompressIt Synthetic Test Corpus"),
    ])
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(private_key.public_key())
        .serial_number(0x2026122201)
        .not_valid_before(datetime(2026, 1, 1, 0, 0, 0, tzinfo=timezone.utc))
        .not_valid_after(datetime(2036, 1, 1, 0, 0, 0, tzinfo=timezone.utc))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=True,
                key_encipherment=False,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=False,
                crl_sign=False,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .sign(private_key=private_key, algorithm=hashes.SHA256())
    )

    with open(content_path, "rb") as fh:
        data = fh.read()

    # NoAttributes omits non-deterministic signingTime so DER bytes stay reproducible.
    der = (
        pkcs7.PKCS7SignatureBuilder()
        .set_data(data)
        .add_signer(cert, private_key, hashes.SHA256())
        .sign(
            serialization.Encoding.DER,
            [
                pkcs7.PKCS7Options.DetachedSignature,
                pkcs7.PKCS7Options.NoAttributes,
                pkcs7.PKCS7Options.Binary,
            ],
        )
    )

    with open(der_out_path, "wb") as fh:
        fh.write(der)
    with open(cert_pem_out_path, "wb") as fh:
        fh.write(cert.public_bytes(serialization.Encoding.PEM))

    print(json.dumps({"ok": True, "derBytes": len(der), "cn": "compressit-test-fixture"}))


def main() -> None:
    if len(sys.argv) < 2:
        raise SystemExit("Usage: generate-pdf-corpus-py.py <assets|sign> ...")
    cmd = sys.argv[1]
    if cmd == "assets" and len(sys.argv) == 3:
        cmd_assets(sys.argv[2])
    elif cmd == "sign" and len(sys.argv) == 5:
        cmd_sign(sys.argv[2], sys.argv[3], sys.argv[4])
    else:
        raise SystemExit(f"Invalid arguments: {sys.argv[1:]}")


if __name__ == "__main__":
    main()
