// What the splash shows at t seconds, as terminal cells. Pure: the terminal and the preview video draw the same.
//
// The mark (mark.ts): "viska" drawn with vertical stripes, one per column in the left half of its cell, two
// pixels per row (▌, or ▘ ▖ for one of them). A copy of the word sits up and to the right of it in soft grey, and
// the original is in front in even white: no dim pixels along its edges (they read as a dark outline). Where the
// two share a cell, only the original is drawn.
//
// The animation (regn): column by column from the left, each stripe falls into place with a small bounce, the
// copy a moment after the original, fading in from above. Then a glint runs across the word.

import type { RGB } from "./color.js";
import { COPY, MARK_COLS, MARK_PIXEL_ROWS, ORIGINAL } from "./mark.js";

export type Cell = { ch: string; fg?: RGB };

/** When the animation has settled, in seconds. */
export const END = 1.8;
const WHITE_AT = 0.95; // the original's white at rest, so the glint has room to lift it
const COPY_GREY = 0.58;
/** How much of the word a pixel needs to be part of the original's shape. */
const SHAPE_AT = 0.35;

const level = (rows: readonly string[], y: number, x: number) => Number.parseInt(rows[y]?.[x] ?? "0", 16) / 15 || 0;
/** How bright a pixel is for how much of the word is there: nothing below a threshold, then grey to white. */
const grey = (v: number) => (v < 0.18 ? 0 : 0.45 + 0.55 * Math.min(1, (v - 0.18) / 0.62) ** 0.8);
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const bounce = (v: number) => {
  const k = clamp01(v);
  const n = 7.5625;
  if (k < 1 / 2.75) return n * k * k;
  if (k < 2 / 2.75) return n * (k - 1.5 / 2.75) ** 2 + 0.75;
  if (k < 2.5 / 2.75) return n * (k - 2.25 / 2.75) ** 2 + 0.9375;
  return n * (k - 2.625 / 2.75) ** 2 + 0.984375;
};
/** A steady pseudo-random number in 0–1 for a column, so every run looks the same. */
const noise = (x: number) => {
  const s = Math.sin(x * 12.9898 + 78.233) * 43758.5453;
  return s - Math.floor(s);
};
const start = (x: number) => 0.05 + 0.6 * (x / MARK_COLS) + 0.12 * noise(x);

export const MARK_ROWS = MARK_PIXEL_ROWS / 2;

/** One pixel at t: which word it shows (1 the original, 2 the copy; the original wins) and how bright, 0–1. */
function pixel(t: number, x: number, y: number): { word: 0 | 1 | 2; g: number } {
  let word: 0 | 1 | 2 = 0;
  let g = 0;
  for (const [rows, delay, id] of [
    [ORIGINAL, 0, 1],
    [COPY, 0.1, 2],
  ] as const) {
    const p = clamp01((t - start(x) - delay) / 0.42);
    if (p <= 0) continue;
    const drop = Math.round((1 - bounce(p)) * (MARK_PIXEL_ROWS + 6));
    const v = level(rows, y + drop, x);
    const fadeIn = p < 1 ? clamp01((y + 1) / 8) : 1; // a falling stripe fades in from above
    if (id === 1 && v >= SHAPE_AT) {
      word = 1;
      g = WHITE_AT * fadeIn;
      break;
    }
    if (id === 2 && grey(v) > 0) {
      word = 2;
      g = COPY_GREY * grey(v) * fadeIn;
    }
  }
  // the glint, once everything has landed
  const k = clamp01((t - 1.3) / 0.45);
  if (word && k > 0 && k < 1) {
    const pos = -10 + k * (MARK_COLS + 20);
    g *= 1 + 0.3 * Math.sin(Math.PI * k) * Math.exp(-(((x + (y - MARK_PIXEL_ROWS / 2) * 0.5 - pos) / 5) ** 2));
  }
  return { word, g: Math.min(1, g) };
}

const shade = (g: number): RGB => [250 * g, 251 * g, 253 * g];

/** The mark at t seconds: MARK_ROWS rows of MARK_COLS cells. */
export function frame(t: number): Cell[][] {
  const rows: Cell[][] = [];
  for (let r = 0; r < MARK_ROWS; r++) {
    const row: Cell[] = [];
    for (let x = 0; x < MARK_COLS; x++) {
      const top = pixel(t, x, 2 * r);
      const bottom = pixel(t, x, 2 * r + 1);
      // One colour per cell: if the original is in it, only the original's half or halves are drawn.
      const word = top.word === 1 || bottom.word === 1 ? 1 : top.word || bottom.word;
      const on = (p: { word: number }) => word !== 0 && p.word === word;
      const [a, b] = [on(top), on(bottom)];
      if (!a && !b) row.push({ ch: " " });
      else row.push({ ch: a && b ? "▌" : a ? "▘" : "▖", fg: shade(Math.max(a ? top.g : 0, b ? bottom.g : 0)) });
    }
    rows.push(row);
  }
  return rows;
}
