// The splash: the mark's data, the frames it becomes, the box and header, and colour detection.

import assert from "node:assert/strict";
import { test } from "node:test";
import { COPY, MARK_COLS, MARK_PIXEL_ROWS, ORIGINAL } from "../src/splash/mark.js";
import { ANIMATED, box, colorMode, fits, header, lines, TOTAL } from "../src/splash/play.js";
import { END, frame, MARK_ROWS } from "../src/splash/scene.js";

const info = { tagline: "lyssnar · viskar · följer upp", version: "v0.8.0 · inget möte igång" };
const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

test("the mark: the word and its copy, the same size, fits an 80-column Terminal.app window", () => {
  for (const rows of [ORIGINAL, COPY]) {
    assert.equal(rows.length, MARK_PIXEL_ROWS);
    for (const r of rows) assert.match(r, new RegExp(`^[0-9a-f]{${MARK_COLS}}$`));
  }
  assert.ok(fits(80));
  assert.ok(!fits(MARK_COLS + 3));
});

test("the stripes fall into place: nothing at the start, the whole mark at the end, and it stays", () => {
  const ink = (t: number) => frame(t).flat().filter((c) => c.ch !== " ").length;
  assert.equal(ink(0), 0);
  assert.ok(ink(0.6) > 0 && ink(0.6) < ink(END));
  assert.deepEqual(frame(END), frame(10));
  const chars = new Set(frame(END).flat().map((c) => c.ch));
  for (const ch of chars) assert.ok(" ▌▘▖".includes(ch), `unexpected ${ch}`);
  assert.equal(frame(END).length, MARK_ROWS);
  for (const row of frame(END)) assert.equal(row.length, MARK_COLS);
});

test("the original in even white, the copy in grey behind it", () => {
  const greys = frame(END).flat().flatMap((c) => (c.fg ? [c.fg[0]] : []));
  const white = Math.max(...greys);
  assert.ok(white > 230, "white");
  const between = greys.filter((g) => g > 160 && g < white - 1);
  assert.equal(between.length, 0, "no dim pixels along the original's edges");
  assert.ok(greys.some((g) => g < 160), "the copy shows in grey");
});

test("the box types itself out after the mark, with the commands and the meeting keys", () => {
  const early = lines(info, "truecolor", END - 0.1).map(plain);
  const done = lines(info, "truecolor", TOTAL).map(plain);
  assert.ok(!early.join("\n").includes("följer upp"));
  const text = done.join("\n");
  for (const s of ["följer upp", "viska förbered", "viska --help", "Under mötet", "avsluta mötet"]) assert.ok(text.includes(s), s);
  for (const l of done.slice(MARK_ROWS + 1)) assert.equal([...l].length, MARK_COLS + 2, `width: ${l}`);
  const b = box(info, MARK_COLS, "truecolor", 0.5).map(plain);
  assert.ok(b[1]!.includes("lyssnar · v") && !b[1]!.includes("följer"));
  const h = plain(header(info, "truecolor")).split("\n");
  assert.equal(h[0]!.trim(), "viska");
  assert.ok(h.some((l) => l.includes("viska --help")));
  // the part that's redrawn in place fits Terminal.app's default 24 rows, with the prompt line above it
  const all = lines(info, "truecolor", TOTAL);
  assert.ok(ANIMATED(all) + 1 <= 24, `${ANIMATED(all)} rows`);
  assert.ok(plain(all[ANIMATED(all) - 1]!).includes("inget möte"), "the version line is the last one redrawn");
});

test("Terminal.app gets 24-bit colour from macOS 26, 256 colours before", () => {
  const env = { TERM_PROGRAM: "Apple_Terminal", TERM: "xterm-256color" };
  assert.equal(colorMode(env, 25), "truecolor");
  assert.equal(colorMode(env, 24), "256");
  assert.equal(colorMode({ ...env, NO_COLOR: "1" }, 25), null);
});
