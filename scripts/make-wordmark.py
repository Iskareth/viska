#!/usr/bin/env python3
"""Viska's mark: the picture (docs/viska-mark.jpg) and the terminal version (src/splash/mark.ts).

    npm run wordmark

The mark: "viska" in Jost Black drawn with thin vertical lines, twice. A copy of the word sits a little up and to
the right of it. In the picture its lines run in the gaps between the original's, so one word shows through the
other; lines thicken inside the letters and taper at their edges (no outlines), with a little blur, glow and
grain, in white.

The terminal can't draw a picture everywhere (Terminal.app can't at all), so it gets the same mark as text: one
vertical stripe per column, two pixels per row, and for each pixel how much of the original and of the copy is
there (0–15). src/splash/scene.ts draws the original in even white and the copy in grey behind it.

Needs Jost (SIL Open Font License) once, outside the repo's dependencies:
    mkdir -p scratch/jost && cd scratch/jost && npm pack @fontsource/jost && tar xzf fontsource-jost-*.tgz
and Pillow and numpy.
"""

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
FONT = ROOT / "scratch/jost/package/files/jost-latin-900-normal.woff"

INK_H = 360          # pixels from the top of the k to the baseline, in the full-size image
LINES = 82           # lines per word
FAT = 0.43           # a line's widest, as a share of the spacing
PROFILE = 0.65       # how quickly a line reaches full width inside a letter (lower: more even lines)
SOFT = 0.026         # how soft the letters' edges are, as a share of the height
SHIFT = (0.13, 0.07)  # the copy: right and up, as shares of the height
ECHO, FADE = 0.88, 0.22  # the copy's brightness, and how much it fades towards its top right
COLS = 72            # terminal columns the mark fills (fits an 80-column window)
CELL = 2.1           # a terminal cell's height over its width


def word_mask(pad):
    size = int(INK_H * 1.4)
    font = ImageFont.truetype(str(FONT), size)
    im = Image.new("L", (size * 5, int(size * 1.8)), 0)
    d, x = ImageDraw.Draw(im), 40
    for ch in "viska":
        d.text((x, 0), ch, font=font, fill=255)
        x += font.getlength(ch) - 0.02 * size
    m = np.array(im)
    ys, xs = np.nonzero(m > 127)
    m = m[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    k = INK_H / m.shape[0]
    m = np.array(Image.fromarray(m).resize((round(m.shape[1] * k), INK_H), Image.LANCZOS)).astype(float) / 255
    return np.pad(m, ((pad, pad), (pad, pad)))


def soften(a):
    return np.array(Image.fromarray((a * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(SOFT * INK_H)), float) / 255


def screen(dens, x0, p, offset, W):
    """One word's lines: per pixel how much is line (0–1), and which line each column belongs to."""
    xs = np.arange(W) + 0.5
    idx = np.clip(np.floor((xs - x0 - offset) / p).astype(int), 0, LINES - 1)
    centre = x0 + offset + (idx + 0.5) * p
    w = np.clip((dens[:, np.clip(centre.astype(int), 0, W - 1)] - 0.12) / 0.68, 0, 1)
    hw = 0.5 * p * FAT * (w * w * (3 - 2 * w)) ** PROFILE
    cover = np.clip(hw - np.abs(xs - centre)[None, :] + 0.5, 0, 1) * (hw > 0.25)
    shade = 0.85 + 0.25 * np.exp(-(((xs - centre) / p + 0.1) / 0.18) ** 2)[None, :]
    return cover * shade, idx


def bounce(k):
    k = np.clip(k, 0, 1)
    n = 7.5625
    return np.where(k < 1 / 2.75, n * k * k, np.where(k < 2 / 2.75, n * (k - 1.5 / 2.75) ** 2 + 0.75,
                    np.where(k < 2.5 / 2.75, n * (k - 2.25 / 2.75) ** 2 + 0.9375, n * (k - 2.625 / 2.75) ** 2 + 0.984375)))


class Mark:
    def __init__(self):
        self.pad = int(0.42 * INK_H)
        m = word_mask(self.pad)
        self.H, self.W = H, W = m.shape
        sx, sy = int(SHIFT[0] * INK_H), int(SHIFT[1] * INK_H)
        copy = np.zeros_like(m)
        copy[: H - sy, sx:] = m[sy:, : W - sx]
        x0, x1 = self.pad, min(W, W - self.pad + sx)
        p = (x1 - x0) / LINES
        self.c1, self.i1 = screen(soften(m), x0, p, 0.0, W)
        self.c2, self.i2 = screen(soften(copy), x0, p, p / 2, W)
        yy, xx = np.mgrid[0:H, 0:W]
        self.echo = ECHO * np.clip(1 - FADE * (0.55 * (xx - x0) / (x1 - x0) + 0.45 * (1 - (yy - self.pad + sy) / INK_H)), 0.2, 1)
        v = (np.arange(H) + 0.5 - self.pad) / INK_H
        self.white = 0.93 * (0.72 + 0.28 * np.sin(np.pi * np.clip(v * 0.9 + 0.05, 0, 1)) ** 0.5)[:, None]
        rng = np.random.default_rng(11)
        self.start1 = 0.05 + 0.6 * (np.arange(LINES) / LINES) + 0.12 * rng.random(LINES)
        self.start2 = self.start1 + 0.1

    def light(self, t):
        """The image at t seconds, as light (0–255, may exceed) on black."""
        H, W = self.H, self.W
        rows = np.arange(H)[:, None]
        out = np.zeros((H, W))
        for cover, idx, start, gain in ((self.c1, self.i1, self.start1, 1.0), (self.c2, self.i2, self.start2, self.echo)):
            p = np.clip((t - start) / 0.42, 0, 1)[idx]               # per column
            drop = ((1 - bounce(p)) * (INK_H + self.pad)).astype(int)
            src = rows + drop[None, :]
            moved = np.where(src < H, np.take_along_axis(cover, np.clip(src, 0, H - 1), axis=0), 0)
            seen = np.clip(p * 5, 0, 1)[None, :] * (p > 0)[None, :]
            # a falling line fades in from above, so nothing is cut off at the image's top edge
            top = self.pad - 0.2 * INK_H
            fade = np.clip((rows - top) / (0.4 * INK_H), 0, 1) ** 1.5
            seen = seen * np.where((p < 1)[None, :], fade, 1)
            out = out + moved * seen * gain
        # a glint across the word once everything has landed
        k = np.clip((t - 1.45) / 0.4, 0, 1)
        if 0 < k < 1:
            yy, xx = np.mgrid[0:H, 0:W]
            pos = -0.2 * W + k * 1.4 * W
            out = out * (1 + 0.55 * np.sin(np.pi * k) * np.exp(-(((xx + (yy - H / 2) * 0.6) - pos) / (0.06 * W)) ** 2))
        return out[..., None] * self.white[..., None] * np.array([246, 248, 250])

    def finish(self, light, grain):
        img = Image.fromarray(np.clip(light, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(INK_H * 0.0021))
        a = np.array(img, float)
        W, H = self.W, self.H
        sm = img.resize((W // 4, H // 4), Image.BILINEAR).filter(ImageFilter.GaussianBlur(7)).resize((W, H), Image.BILINEAR)
        a = a + 0.47 * np.array(sm, float)
        if grain:
            g = np.random.default_rng(3).normal(0, 10, (H, W, 1))
            a = a + g * np.clip(a.mean(-1, keepdims=True) / 255, 0, 1) * 1.2
        return np.clip(a, 0, 255)


def crop_box(a, aspect):
    lit = a.max(-1) > 6
    ys, xs = np.nonzero(lit)
    x0, x1, y0, y1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
    w, h = x1 - x0, y1 - y0
    if w / h > aspect:
        grow = int(w / aspect) - h
        y0, y1 = y0 - grow // 2, y1 + grow - grow // 2
    else:
        grow = int(h * aspect) - w
        x0, x1 = x0 - grow // 2, x1 + grow - grow // 2
    return x0, y0, x1, y1


def terminal(cols=COLS, top=0.12, bottom=0.06):
    """Per column and half row (a pixel), how much of the original and of the copy is there, 0–1."""
    pad = int(0.42 * INK_H)
    sx, sy = int(SHIFT[0] * INK_H), int(SHIFT[1] * INK_H)
    mask = word_mask(pad)
    H, W = mask.shape
    copy = np.zeros_like(mask)
    copy[: H - sy, sx:] = mask[sy:, : W - sx]
    d1, d2 = soften(mask), soften(copy)
    x0, x1 = pad, min(W, W - pad + sx)
    colw = (x1 - x0) / cols
    half = colw * CELL / 2
    y0, y1 = pad - sy - top * INK_H, pad + INK_H + bottom * INK_H
    n = int(np.ceil((y1 - y0) / half / 2)) * 2
    yy, xx = np.mgrid[0:H, 0:W]
    fade = np.clip(1 - FADE * (0.55 * (xx - x0) / (x1 - x0) + 0.45 * (1 - (yy - pad + sy) / INK_H)), 0.2, 1)
    a, b = np.zeros((n, cols)), np.zeros((n, cols))
    for j in range(n):
        ya, yb = int(y0 + j * half), max(int(y0 + j * half) + 1, int(y0 + (j + 1) * half))
        for c in range(cols):
            xa, xb = int(x0 + (c + 0.25) * colw), int(x0 + (c + 0.75) * colw) + 1  # the stripe: a column's left half
            a[j, c] = d1[ya:yb, xa:xb].mean()
            b[j, c] = d2[ya:yb, xa:xb].mean() * fade[(ya + yb) // 2, (xa + xb) // 2]
    return a, b


def write_ts(a, b):
    def rows(m):
        return ",\n  ".join(json.dumps("".join("0123456789abcdef"[min(15, int(v * 16))] for v in row)) for row in m)
    (ROOT / "src/splash/mark.ts").write_text(
        "// Generated by scripts/make-wordmark.py (npm run wordmark). Don't edit by hand.\n"
        "// Viska's mark for the terminal: one stripe per column, two pixels per row. Each string is a row of pixels,\n"
        "// each character how much of the word is there, 0 (none) to f (all): the original, and the copy that sits\n"
        "// a little up and to the right of it.\n\n"
        f"export const MARK_COLS = {a.shape[1]};\n"
        f"export const MARK_PIXEL_ROWS = {a.shape[0]};\n"
        f"export const ORIGINAL: readonly string[] = [\n  {rows(a)},\n];\n"
        f"export const COPY: readonly string[] = [\n  {rows(b)},\n];\n"
    )


def main():
    if not FONT.exists():
        sys.exit(f"Jost is missing: {FONT}\nSee the top of this file for how to get it.")
    mark = Mark()
    final = mark.finish(mark.light(10), grain=True)
    x0, y0, x1, y1 = crop_box(final, 2.35)
    x0, y0 = max(0, x0), max(0, y0)
    big = final[y0:y1, x0:x1]
    (ROOT / "docs").mkdir(exist_ok=True)
    Image.fromarray((big + np.array([3, 3, 5])).clip(0, 255).astype(np.uint8)).save(ROOT / "docs/viska-mark.jpg", quality=92)
    a, b = terminal()
    write_ts(a, b)
    print(f"docs/viska-mark.jpg ({big.shape[1]}×{big.shape[0]}); src/splash/mark.ts ({a.shape[1]} columns, {a.shape[0] // 2} rows)")


if __name__ == "__main__":
    main()
