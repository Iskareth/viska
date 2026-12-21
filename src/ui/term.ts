// Small helpers for writing to the terminal: colour (or none), the full-screen view, raw keys, ~ for home.

import { homedir } from "node:os";
import { AMBER, BLUE, type ColorMode, CREAM, NAVY, ORANGE, RED, type RGB, sgr, SKY, TEXT_2, TEXT_3 } from "../splash/color.js";
import { colorMode } from "../splash/play.js";

export const mode: ColorMode | null = process.stdout.isTTY ? colorMode(process.env) : null;

export const paint = (text: string, c: RGB) => (mode ? `${sgr(c, mode, "fg")}${text}\x1b[39m` : text);
export const bold = (text: string) => (mode ? `\x1b[1m${text}\x1b[22m` : text);
export const dim = (text: string) => paint(text, TEXT_3);
export const soft = (text: string) => paint(text, TEXT_2);
/** The chrome's colours for the two speakers: warm for the client, cool for you; red for recording. */
export const COLORS = { Kund: AMBER, Du: SKY, rec: RED, ok: SKY, warn: ORANGE };
/** The cards' kinds, from the same bands: cream for an answer the client waits for, sky for a question to ask,
 * amber for something to bring up. */
export const CARD_COLORS = { svar: CREAM, fråga: SKY, "ta upp": AMBER };
/** A prototype being built: the chrome's blue, with white text. */
export const PROTO_COLOR = BLUE;

/** A label on a block of colour, in navy (or another ink). Without colour: [LABEL]. Either way two wider than
 * the text. */
export const chip = (text: string, bg: RGB, ink: RGB = NAVY) =>
  mode ? `${sgr(bg, mode, "bg")}${sgr(ink, mode, "fg")}\x1b[1m ${text} \x1b[22m\x1b[39m\x1b[49m` : `[${text}]`;

export const tilde = (p: string) => (p.startsWith(homedir()) ? `~${p.slice(homedir().length)}` : p);

/** Visible width of a string, without its colour codes. */
export const width = (s: string) => [...s.replace(/\x1b\[[0-9;]*m/g, "")].length;

/** Words wrapped to a width; long words are cut. */
export function wrap(text: string, w: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    let wd = word;
    while ([...wd].length > w) {
      if (line) {
        out.push(line);
        line = "";
      }
      out.push([...wd].slice(0, w).join(""));
      wd = [...wd].slice(w).join("");
    }
    if (!line) line = wd;
    else if ([...line].length + 1 + [...wd].length <= w) line += ` ${wd}`;
    else {
      out.push(line);
      line = wd;
    }
  }
  if (line) out.push(line);
  return out.length ? out : [""];
}

export const screen = {
  enter: () => process.stdout.write("\x1b[?1049h\x1b[?25l"),
  leave: () => process.stdout.write("\x1b[?25h\x1b[?1049l"),
  draw: (lines: string[]) => process.stdout.write(`\x1b[H${lines.map((l) => `${l}\x1b[K`).join("\n")}\x1b[J`),
};

/** Raw keys until the returned function is called. Ctrl-C arrives as "\x03". */
export function keys(on: (key: string) => void): () => void {
  const stdin = process.stdin;
  if (!stdin.isTTY) return () => {};
  stdin.setRawMode(true);
  stdin.resume();
  const handler = (b: Buffer) => on(b.toString());
  stdin.on("data", handler);
  return () => {
    stdin.off("data", handler);
    stdin.setRawMode(false);
    stdin.pause();
  };
}

/** One key from a set, for questions like "↵ spela in · q avsluta". An empty set takes any key. */
export const waitKey = (allowed: string[]) =>
  new Promise<string>((resolve) => {
    const stop = keys((k) => {
      const key = k === "\r" || k === "\n" ? "enter" : k === "\x03" ? "ctrl-c" : k.toLowerCase();
      if (!allowed.length || allowed.includes(key) || key === "ctrl-c") {
        stop();
        resolve(key);
      }
    });
  });
