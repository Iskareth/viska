// Writes the splash's frames as terminal cells to preview/frames.json, for scripts/render-preview.py.
// The same scene code as in the terminal, so the video shows exactly what `viska` draws.

import { mkdirSync, writeFileSync } from "node:fs";
import { MARK_COLS } from "../src/splash/mark.js";
import { lines, TOTAL } from "../src/splash/play.js";
import { END, frame } from "../src/splash/scene.js";

const FPS = 30;
const hex = (c?: readonly number[]) =>
  c ? `#${c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("")}` : null;
const info = { tagline: "lyssnar · viskar · följer upp", version: "v0.10.0 · inget möte igång" };
const times = Array.from({ length: Math.round(TOTAL * FPS) + 1 }, (_, i) => Math.min(TOTAL, i / FPS));
mkdirSync("preview", { recursive: true });
writeFileSync(
  "preview/frames.json",
  JSON.stringify({
    fps: FPS,
    cols: MARK_COLS,
    end: END,
    total: TOTAL,
    times,
    frames: times.map((t) => frame(t).map((row) => row.map((c) => [c.ch, hex(c.fg)]))),
    // the box under the mark, as the ANSI lines Viska prints (truecolor)
    boxes: times.map((t) => lines(info, "truecolor", t).slice(frame(t).length + 1)),
  }),
);
console.log(`preview/frames.json: ${times.length} frames`);
