#!/usr/bin/env python3
"""Generate the Sona toolbar icons (rounded purple tile + white waveform)."""
import math
import os
import struct
import zlib

OUT = os.path.join(os.path.dirname(__file__), "..", "src", "icons")

BG_A = (196, 178, 255)
BG_B = (94, 58, 214)
WHITE = (255, 255, 255)


def lerp(a, b, t):
    return a + (b - a) * t


def mix(c0, c1, t):
    return tuple(int(round(lerp(c0[i], c1[i], t))) for i in range(3))


def rounded_box_sdf(px, py, cx, cy, half, radius):
    qx = abs(px - cx) - (half - radius)
    qy = abs(py - cy) - (half - radius)
    return math.hypot(max(qx, 0.0), max(qy, 0.0)) + min(max(qx, qy), 0.0) - radius


def capsule_sdf(px, py, x, y0, y1, r):
    # vertical segment (x, y0)-(x, y1)
    if py < y0:
        return math.hypot(px - x, y0 - py) - r
    if py > y1:
        return math.hypot(px - x, py - y1) - r
    return abs(px - x) - r


def coverage(sdf):
    # 1px-wide analytic-ish antialias band
    return max(0.0, min(1.0, 0.5 - sdf))


def make(size):
    S = 4
    W = size * S
    cx = cy = W / 2.0
    half = W / 2.0
    radius = W * 0.275

    bar_w = W * 0.070
    gap = W * 0.042
    heights = (0.20, 0.335, 0.455, 0.30, 0.215)
    total = len(heights) * bar_w + (len(heights) - 1) * gap
    x0 = (W - total) / 2.0
    bars = []
    for i, h in enumerate(heights):
        bx = x0 + i * (bar_w + gap) + bar_w / 2.0
        bh = h * W
        bars.append((bx, cy - bh / 2.0, cy + bh / 2.0, bar_w / 2.0))

    pixels = bytearray(W * W * 4)
    for y in range(W):
        py = y + 0.5
        for x in range(W):
            px = x + 0.5
            o = (y * W + x) * 4
            bg_sdf = rounded_box_sdf(px, py, cx, cy, half - 0.5, radius)
            bg_a = coverage(bg_sdf)
            if bg_a <= 0:
                continue
            t = min(1.0, max(0.0, (px + py) / (2.0 * W)))
            bg = mix(BG_A, BG_B, t)
            shine = max(0.0, 1.0 - py / (W * 0.7)) * 0.12
            bg = tuple(min(255, int(c + (255 - c) * shine)) for c in bg)

            bar_a = 0.0
            for bx, by0, by1, br in bars:
                bar_a = max(bar_a, coverage(capsule_sdf(px, py, bx, by0 + br, by1 - br, br)))
            col = mix(bg, WHITE, bar_a)
            pixels[o:o + 4] = bytes((col[0], col[1], col[2], int(round(bg_a * 255))))

    # Box-filter the supersampled image down to the requested size.
    raw = bytearray()
    n = S * S
    for y in range(size):
        raw.append(0)  # filter: none
        for x in range(size):
            r = g = b = a = 0
            for sy in range(S):
                base = ((y * S + sy) * W + x * S) * 4
                for sx in range(S):
                    o = base + sx * 4
                    r += pixels[o]
                    g += pixels[o + 1]
                    b += pixels[o + 2]
                    a += pixels[o + 3]
            raw.extend((r // n, g // n, b // n, a // n))

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(bytes(raw), 9))
    png += chunk(b"IEND", b"")
    return png


def main():
    os.makedirs(OUT, exist_ok=True)
    for size in (16, 32, 48, 128):
        path = os.path.join(OUT, f"icon{size}.png")
        with open(path, "wb") as fh:
            fh.write(make(size))
        print("wrote", path)


if __name__ == "__main__":
    main()
