#!/usr/bin/env python3
"""Generate every MIYIN （迷音） app-icon asset from the approved master artwork.

Master treatment
----------------
The approved artwork (1600x1600) is a rounded-square illustration on white
corners.  The full-bleed square master crops box (120, 40)-(1480, 1400):
that removes every white corner while keeping the whole face, messy hair
and both orange headphone pads, and slightly enlarges the face for small
sizes.  All platform assets are then derived from
``assets/icon/miyin-icon-1024.png`` so they can be regenerated without the
original file:

    python3 scripts/generate-miyin-icons.py            # from master
    python3 scripts/generate-miyin-icons.py --source <approved-artwork.webp>

Derivatives
-----------
* Android legacy mipmaps: full-bleed square; ``*_round`` uses the adaptive
  composition (inset artwork on the purple-pink gradient) circle-masked.
* Android adaptive foreground (108dp canvas): artwork inset to 76% and
  shifted up, so the 72dp visible viewport / 66dp safe-zone circle never
  cuts the face or the orange pads; background is the matching gradient
  (``drawable/ic_launcher_background.xml``).
* Tauri desktop PNGs / ICO / ICNS: squircle-masked (transparent corners),
  matching the artwork's own rounded-square presentation.  The ICO keeps
  the repo contract: 16/24/32/48/64/128 as 32-bit DIB, 256 as PNG.
* Tauri android/ios icon sets, web favicon + apple-touch-icon, the in-app
  brand image (``src/assets/miyin-icon.png``), Android splash badge and the
  legacy Capacitor splash screens.
"""

from __future__ import annotations

import argparse
import io
import struct
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
MASTER_PATH = ROOT / "assets/icon/miyin-icon-1024.png"
CLAY_MASTER_PATH = ROOT / "assets/icon/miyin-icon-clay-1024.png"
CROP_BOX = (120, 40, 1480, 1400)  # in the 1600x1600 approved artwork

# Vertical purple -> pink gradient sampled from the artwork's background.
GRADIENT_STOPS = [
    (0.00, (42, 10, 94)),
    (0.45, (94, 32, 140)),
    (0.75, (160, 64, 150)),
    (1.00, (205, 102, 164)),
]


def gradient(size: int) -> Image.Image:
    """Square vertical gradient matching the artwork background."""
    img = Image.new("RGB", (1, size))
    px = img.load()
    for y in range(size):
        t = y / max(size - 1, 1)
        for (t0, c0), (t1, c1) in zip(GRADIENT_STOPS, GRADIENT_STOPS[1:]):
            if t0 <= t <= t1:
                f = 0 if t1 == t0 else (t - t0) / (t1 - t0)
                px[0, y] = tuple(round(a + (b - a) * f) for a, b in zip(c0, c1))
                break
    return img.resize((size, size)).convert("RGBA")


def resize(img: Image.Image, size: int) -> Image.Image:
    return img.resize((size, size), Image.LANCZOS)


def masked(img: Image.Image, shape: str) -> Image.Image:
    """Apply an anti-aliased squircle/circle alpha mask at 4x supersample."""
    size = img.width
    ss = 4
    mask = Image.new("L", (size * ss, size * ss), 0)
    draw = ImageDraw.Draw(mask)
    if shape == "circle":
        draw.ellipse((0, 0, size * ss - 1, size * ss - 1), fill=255)
    else:  # squircle-ish rounded rect, radius 22.5%
        draw.rounded_rectangle(
            (0, 0, size * ss - 1, size * ss - 1),
            radius=round(size * ss * 0.225),
            fill=255,
        )
    mask = mask.resize((size, size), Image.LANCZOS)
    out = img.convert("RGBA").copy()
    out.putalpha(mask)
    return out


def adaptive_canvas(master: Image.Image, size: int) -> Image.Image:
    """108dp adaptive-icon canvas: gradient bg + artwork inset to 76%.

    The artwork is shifted up (top at 10% of canvas) so the visible 72dp
    viewport crops only hair tips / pad tips, never the face or pads.
    """
    canvas = gradient(size)
    art = resize(master, round(size * 0.76))
    canvas.alpha_composite(art, ((size - art.width) // 2, round(size * 0.10)))
    return canvas


def foreground_canvas(master: Image.Image, size: int) -> Image.Image:
    """Transparent adaptive foreground layer (same geometry as above)."""
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    art = resize(master, round(size * 0.76))
    canvas.alpha_composite(art, ((size - art.width) // 2, round(size * 0.10)))
    return canvas


def save(img: Image.Image, path: Path, quantize: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if quantize:
        # 256-colour palette: ~6x smaller for this flat-colour artwork.
        # Not used for the Tauri desktop PNGs (repo tests require RGBA).
        img = img.quantize(colors=256, method=Image.Quantize.FASTOCTREE)
    img.save(path, optimize=True)
    print(f"{path.relative_to(ROOT)}  {img.width}x{img.height}")


# --- ICO (16..128 DIB32 + 256 PNG, per repo test contract) -------------------

def _dib(img: Image.Image) -> bytes:
    w, h = img.size
    rgba = img.convert("RGBA")
    rows = []
    for y in range(h - 1, -1, -1):  # bottom-up BGRA
        row = bytearray()
        for x in range(w):
            r, g, b, a = rgba.getpixel((x, y))
            row += bytes((b, g, r, a))
        rows.append(bytes(row))
    xor_mask = b"".join(rows)
    and_row = ((w + 31) // 32) * 4
    and_mask = b"\x00" * and_row * h
    header = struct.pack(
        "<IiiHHIIiiII", 40, w, h * 2, 1, 32, 0, len(xor_mask) + len(and_mask), 0, 0, 0, 0
    )
    return header + xor_mask + and_mask


def save_ico(master: Image.Image, path: Path) -> None:
    sizes = [16, 24, 32, 48, 64, 128, 256]
    blobs = []
    for s in sizes:
        img = masked(resize(master, s), "squircle")
        if s == 256:
            buf = io.BytesIO()
            img.save(buf, format="PNG", optimize=True)
            blobs.append(buf.getvalue())
        else:
            blobs.append(_dib(img))
    header = struct.pack("<HHH", 0, 1, len(sizes))
    offset = len(header) + 16 * len(sizes)
    entries = b""
    for s, blob in zip(sizes, blobs):
        entries += struct.pack(
            "<BBBBHHII", s % 256, s % 256, 0, 0, 1, 32, len(blob), offset
        )
        offset += len(blob)
    path.write_bytes(header + entries + b"".join(blobs))
    print(f"{path.relative_to(ROOT)}  ICO {sizes}")


def save_icns(master: Image.Image, path: Path) -> None:
    # Manual ICNS container with palette-quantised PNG entries for the full
    # size ladder (PIL's writer omits 16/32 @1x and stores unoptimised PNGs).
    entries = [
        (b"icp4", 16), (b"icp5", 32), (b"ic11", 32), (b"ic12", 64),
        (b"ic07", 128), (b"ic13", 256), (b"ic08", 256), (b"ic14", 512),
        (b"ic09", 512), (b"ic10", 1024),
    ]
    body = b""
    for ostype, size in entries:
        img = masked(resize(master, size), "squircle")
        img = img.quantize(colors=256, method=Image.Quantize.FASTOCTREE)
        buf = io.BytesIO()
        img.save(buf, format="PNG", optimize=True)
        blob = buf.getvalue()
        body += ostype + struct.pack(">I", len(blob) + 8) + blob
    path.write_bytes(b"icns" + struct.pack(">I", len(body) + 8) + body)
    print(f"{path.relative_to(ROOT)}  ICNS {[s for _, s in entries]}")


# --- platform sets -----------------------------------------------------------

ANDROID_DENSITIES = {  # density -> (legacy px, foreground px)
    "mdpi": (48, 108),
    "hdpi": (72, 162),
    "xhdpi": (96, 216),
    "xxhdpi": (144, 324),
    "xxxhdpi": (192, 432),
}


def android_set(master: Image.Image, res_dir: Path, names: list[str]) -> None:
    for density, (legacy, fg) in ANDROID_DENSITIES.items():
        folder = res_dir / f"mipmap-{density}"
        square = resize(master, legacy)
        round_img = masked(resize(adaptive_canvas(master, 432), legacy), "circle")
        foreground = foreground_canvas(master, fg)
        for name in names:
            save(square, folder / f"{name}.png", quantize=True)
            save(round_img, folder / f"{name}_round.png", quantize=True)
            save(foreground, folder / f"{name}_foreground.png", quantize=True)


def splash_screen(master: Image.Image, w: int, h: int) -> Image.Image:
    """Legacy Capacitor splash: gradient + centred squircle badge."""
    bg = gradient(max(w, h)).resize((w, h))
    badge_size = round(min(w, h) * 0.42)
    badge = masked(resize(master, badge_size), "squircle")
    bg.alpha_composite(badge, ((w - badge_size) // 2, (h - badge_size) // 2))
    return bg


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", help="approved artwork to rebuild the master from")
    parser.add_argument("--clay-source", help="3D clay artwork to rebuild the clay master from")
    args = parser.parse_args()

    if args.source:
        src = Image.open(args.source).convert("RGB")
        master = resize(src.crop(CROP_BOX).convert("RGBA"), 1024)
        save(master, MASTER_PATH)
    else:
        master = Image.open(MASTER_PATH).convert("RGBA")
        assert master.size == (1024, 1024), master.size

    # 3D clay variant: splash / about hero / alternate launcher icon.
    if args.clay_source:
        src = Image.open(args.clay_source).convert("RGB")
        clay = resize(src.crop(CROP_BOX).convert("RGBA"), 1024)
        save(clay, CLAY_MASTER_PATH)
    else:
        clay = Image.open(CLAY_MASTER_PATH).convert("RGBA")
        assert clay.size == (1024, 1024), clay.size

    # Android (Capacitor app): both ic_launcher and ic_launcher_melune.
    res = ROOT / "android/app/src/main/res"
    android_set(master, res, ["ic_launcher", "ic_launcher_melune"])
    android_set(clay, res, ["ic_launcher_clay"])

    # Android 12+ splash badge: 3D clay artwork (288dp canvas, badge
    # inside the 192dp circle).
    splash = Image.new("RGBA", (1152, 1152), (0, 0, 0, 0))
    badge = masked(resize(clay, 512), "squircle")
    splash.alpha_composite(badge, ((1152 - 512) // 2, (1152 - 512) // 2))
    save(splash, res / "drawable-nodpi/ic_splash_melune.png", quantize=True)

    # Legacy Capacitor splash screens: clay badge (keep existing dimensions).
    for path in sorted(res.glob("drawable*/splash.png")):
        with Image.open(path) as old:
            w, h = old.size
        save(splash_screen(clay, w, h), path, quantize=True)

    # Tauri desktop icons.
    icons = ROOT / "src-tauri/icons"
    for name, size in [
        ("32x32.png", 32),
        ("64x64.png", 64),
        ("128x128.png", 128),
        ("128x128@2x.png", 256),
        ("icon.png", 512),
        ("Square30x30Logo.png", 30),
        ("Square44x44Logo.png", 44),
        ("Square71x71Logo.png", 71),
        ("Square89x89Logo.png", 89),
        ("Square107x107Logo.png", 107),
        ("Square142x142Logo.png", 142),
        ("Square150x150Logo.png", 150),
        ("Square284x284Logo.png", 284),
        ("Square310x310Logo.png", 310),
        ("StoreLogo.png", 50),
    ]:
        save(masked(resize(master, size), "squircle"), icons / name)
    save_ico(master, icons / "icon.ico")
    save_icns(master, icons / "icon.icns")

    # Tauri mobile icon sets (kept in sync even though Android ships via
    # Capacitor): android mipmaps + iOS AppIcon ladder (full-bleed, no alpha).
    android_set(master, icons / "android", ["ic_launcher"])
    for path in sorted((icons / "ios").glob("*.png")):
        with Image.open(path) as old:
            size = old.width
        save(resize(master, size).convert("RGB"), path, quantize=True)

    # Web: favicon (squircle), apple-touch-icon (full-bleed; iOS masks it),
    # and the in-app brand image used by PureToneMark.
    save(masked(resize(master, 192), "squircle"), ROOT / "public/favicon.png", quantize=True)
    save(resize(master, 180).convert("RGB"), ROOT / "public/apple-touch-icon.png", quantize=True)
    save(masked(resize(master, 256), "squircle"), ROOT / "src/assets/miyin-icon.png", quantize=True)
    # Clay hero for the splash overlay + about cards.
    save(masked(resize(clay, 512), "squircle"), ROOT / "src/assets/miyin-icon-clay.png", quantize=True)


if __name__ == "__main__":
    main()
