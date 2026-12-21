// Viska's colours: the mark is white and grey (scene.ts); the UI's few accents come from the chrome of the
// reference: electric blue, sky, ice, silver, red-orange, orange, amber, cream. Also the conversions a terminal needs.

export type RGB = readonly [number, number, number];

export const hex = (h: string): RGB => {
  const n = Number.parseInt(h.replace("#", ""), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

export const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const mix = (a: RGB, b: RGB, k: number): RGB => {
  const t = clamp01(k);
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
};
export const scale = (c: RGB, k: number): RGB => [c[0] * k, c[1] * k, c[2] * k];

export const BLACK: RGB = [0, 0, 0];
export const WHITE = hex("#f3f5f7");
export const BLUE = hex("#3f7fe0");
export const SKY = hex("#8cc8f5");
export const ICE = hex("#dff4ff");
export const SILVER = hex("#c9d3dc");
export const RED = hex("#eb6044");
export const ORANGE = hex("#ee7a3a");
export const AMBER = hex("#f5a457");
export const CREAM = hex("#fde3b8");
/** Ink for text on a chip of colour. */
export const NAVY = hex("#0f1530");
export const TEXT_2 = hex("#a8afb9");
export const TEXT_3 = hex("#7a828d");

export type ColorMode = "truecolor" | "256";

/** The nearest colour in xterm's 256-colour palette (the 6×6×6 cube or the grey ramp). */
export function to256(c: RGB): number {
  const [r, g, b] = c.map((v) => Math.round(Math.max(0, Math.min(255, v)))) as [number, number, number];
  const level = (v: number) => (v < 48 ? 0 : v < 115 ? 1 : Math.floor((v - 35) / 40));
  const steps = [0, 95, 135, 175, 215, 255];
  const [ri, gi, bi] = [level(r), level(g), level(b)];
  const cube = 16 + 36 * ri + 6 * gi + bi;
  const cubeRgb = [steps[ri], steps[gi], steps[bi]] as number[];
  const grey = Math.round((r + g + b) / 3);
  const gi2 = grey > 238 ? 23 : Math.max(0, Math.round((grey - 8) / 10));
  const greyV = 8 + gi2 * 10;
  const dist = (x: number[], y: number[]) => (x[0]! - y[0]!) ** 2 + (x[1]! - y[1]!) ** 2 + (x[2]! - y[2]!) ** 2;
  return dist([r, g, b], cubeRgb) <= dist([r, g, b], [greyV, greyV, greyV]) ? cube : 232 + gi2;
}

export const sgr = (c: RGB, mode: ColorMode, layer: "fg" | "bg") => {
  const base = layer === "fg" ? 38 : 48;
  if (mode === "256") return `\x1b[${base};5;${to256(c)}m`;
  const [r, g, b] = c.map((v) => Math.round(Math.max(0, Math.min(255, v))));
  return `\x1b[${base};2;${r};${g};${b}m`;
};
