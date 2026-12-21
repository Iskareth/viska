#!/usr/bin/env python3
"""A preview of the splash in a terminal window: preview/viska-splash.mp4 and preview/viska-splash.png (the last
frame). Draws the cells from preview/frames.json (scripts/preview-frames.ts), the same scene as Viska's, the way a
terminal draws block characters: ▌ the cell's left half, ▘ ▖ its top or bottom quarter.

    npm run preview
"""

import json
import re
import subprocess
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "preview"
W = 1280
CW, CH = 11, 22  # a cell, about a 15 pt font
FONT = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf", 18)
BG, DIM, TEXT, TEXT2, TEXT3 = (14, 15, 18), (122, 130, 141), (243, 245, 247), (168, 175, 185), (122, 130, 141)
BORDER = tuple(round(c * 0.45) for c in (201, 211, 220))
PROMPT, COMMAND = "isak@macbook ~ % ", "viska"
TAGLINE, VERSION = "lyssnar · viskar · följer upp", "v0.8.0 · inget möte igång"
PAD = 2

meta = json.loads((OUT / "frames.json").read_text())
COLS = meta["cols"]
frames = meta["frames"]
ROWS = len(frames[0])

win_w = (COLS + PAD * 2) * CW + 64
BOX = len(meta["boxes"][-1])
win_h = (ROWS + BOX + 4) * CH + 40 + 40
H = max(720, (win_h + 80) // 2 * 2)
win_x, win_y = (W - win_w) // 2, (H - win_h) // 2
ox, oy = win_x + 32, win_y + 40 + 18


def text_at(d, col, row, s, fill):
    for i, ch in enumerate(s):
        d.text((ox + (col + i) * CW, oy + row * CH), ch, fill=fill, font=FONT)


def window(typed, cursor, mark=None, box=None):
    img = Image.new("RGB", (W, H), (0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([win_x, win_y, win_x + win_w, win_y + win_h], radius=14, fill=BG, outline=(42, 46, 53))
    d.rounded_rectangle([win_x, win_y, win_x + win_w, win_y + 40], radius=14, fill=(22, 24, 28))
    d.rectangle([win_x + 1, win_y + 26, win_x + win_w - 1, win_y + 40], fill=(22, 24, 28))
    for i, c in enumerate([(255, 95, 87), (254, 188, 46), (40, 200, 64)]):
        cx = win_x + 22 + i * 22
        d.ellipse([cx - 6, win_y + 14, cx + 6, win_y + 26], fill=c)
    d.text((win_x + win_w / 2, win_y + 20), "viska — zsh", fill=DIM, font=FONT, anchor="mm")
    text_at(d, 0, 0, PROMPT, DIM)
    text_at(d, len(PROMPT), 0, COMMAND[:typed], TEXT)
    if cursor:
        x = ox + (len(PROMPT) + typed) * CW
        d.rectangle([x, oy + 2, x + CW - 2, oy + CH - 2], fill=(200, 204, 210))
    if mark is not None:
        for r, row in enumerate(mark):
            for c, (ch, color) in enumerate(row):
                if ch == " " or not color:
                    continue
                x, y = ox + (PAD + c) * CW, oy + (2 + r) * CH
                h = CH // 2
                rect = {"▌": (0, CH), "▘": (0, h), "▖": (h, CH)}[ch]
                d.rectangle([x, y + rect[0], x + CW // 2 - 1, y + rect[1] - 1], fill=color)
    if box is not None:
        # the box lines exactly as Viska prints them: text with truecolor codes
        for r, line in enumerate(box):
            col, color = 0, TEXT
            for m in re.finditer(r"\x1b\[([0-9;]*)m|([^\x1b]+)", line):
                if m.group(1) is not None:
                    codes = m.group(1).split(";")
                    if codes[:2] == ["38", "2"]:
                        color = tuple(int(v) for v in codes[2:5])
                    elif codes == ["0"]:
                        color = TEXT
                else:
                    text_at(d, col, 3 + ROWS + r, m.group(2), color)
                    col += len(m.group(2))
    return img


def video():
    yield from (window(0, i // 8 % 2 == 0) for i in range(12))
    for k in range(1, len(COMMAND) + 1):
        yield from (window(k, True) for _ in range(3))
    yield from (window(len(COMMAND), True) for _ in range(6))
    for f, b in zip(frames, meta["boxes"]):
        yield window(len(COMMAND), False, f, b)
    last = window(len(COMMAND), False, frames[-1], meta["boxes"][-1])
    last.save(OUT / "viska-splash.png")
    yield from (last for _ in range(90))


OUT.mkdir(exist_ok=True)
tmp = OUT / "tmp-splash.mp4"
ff = subprocess.Popen(["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}",
                       "-r", "30", "-i", "-", "-c:v", "libx264", "-crf", "16", "-preset", "veryfast", "-pix_fmt",
                       "yuv420p", str(tmp)], stdin=subprocess.PIPE)
for im in video():
    ff.stdin.write(im.tobytes())
ff.stdin.close()
if ff.wait() == 0:
    tmp.rename(OUT / "viska-splash.mp4")
    print("wrote preview/viska-splash.mp4 and preview/viska-splash.png")
