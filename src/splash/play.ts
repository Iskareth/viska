// The splash: Viska's mark, its stripes falling into place in under two seconds (scene.ts), then a rounded box
// with the tagline, the commands most used and the keys during a meeting. Plain text and colour, so it works in
// any terminal, Terminal.app included, and asks the terminal nothing. Any key skips to the end; Ctrl-C leaves.
// Without colour, a terminal, or room: less.

import { release } from "node:os";
import { BLACK, type ColorMode, mix, type RGB, sgr, SILVER, SKY, TEXT_2, TEXT_3, WHITE } from "./color.js";
import { type Cell, END, frame } from "./scene.js";
import { MARK_COLS } from "./mark.js";

export const PAD = 2;
const FPS = 30;

export type SplashInfo = { tagline: string; version: string };

/** Whether the mark fits the terminal's width; narrower windows get the text header. */
export const fits = (columns: number) => MARK_COLS + PAD * 2 <= columns;

/**
 * How many colours the terminal shows. Terminal.app draws 24-bit colour from macOS 26 (Darwin 25) but doesn't say
 * so in COLORTERM, so it's recognised by name and version.
 */
export function colorMode(
  env: NodeJS.ProcessEnv,
  darwin = process.platform === "darwin" ? Number.parseInt(release(), 10) : 0,
): ColorMode | null {
  if (env.NO_COLOR) return null;
  const ct = (env.COLORTERM ?? "").toLowerCase();
  if (ct === "truecolor" || ct === "24bit") return "truecolor";
  if (["iTerm.app", "WezTerm", "ghostty", "vscode"].includes(env.TERM_PROGRAM ?? "")) return "truecolor";
  if (env.TERM_PROGRAM === "Apple_Terminal" && darwin >= 25) return "truecolor";
  if ((env.TERM ?? "").includes("256color")) return "256";
  return null;
}

const fg = (c: RGB, mode: ColorMode) => sgr(c, mode, "fg");
const RESET = "\x1b[0m";
const same = (a?: RGB, b?: RGB) => a === b || (!!a && !!b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2]);

/** One line of ANSI per row of cells; colours are only written when they change. */
export function toAnsi(rows: Cell[][], mode: ColorMode): string[] {
  return rows.map((row) => {
    let out = " ".repeat(PAD);
    let color: RGB | undefined;
    for (const cell of row) {
      if (cell.ch !== " " && cell.fg && !same(cell.fg, color)) {
        out += fg(cell.fg, mode);
        color = cell.fg;
      }
      out += cell.ch;
    }
    return `${out}${RESET}`;
  });
}

/** The commands most used, and the keys during a meeting: two columns in the box. `viska --help` has the rest. */
export const HELP: { commands: [string, string][]; keys: [string, string][] } = {
  commands: [
    ["viska spela-in", "spela in direkt"],
    ["viska förbered <namn>", "brief före mötet"],
    ["viska efter", "efterarbetet"],
    ["viska inställningar", "mikrofon, kalender"],
    ["viska kolla", "vad som saknas"],
    ["viska --help", "alla kommandon"],
  ],
  keys: [
    ["m", "markera ett ögonblick"],
    ["x", "göm senaste kortet"],
    ["d", "varför kortet kom"],
    ["p", "prototyp (Kunder)"],
    ["a", "agendan, bocka av"],
    ["q q", "avsluta mötet"],
  ],
};
const NAME_W = 22;
const RIGHT_AT = 42; // where the keys' column starts, inside the box
const KEY_W = 4;

/**
 * The box under the mark: a rounded border; the tagline and the version, typed out as far as `shown` (0–1); then,
 * once they are typed, the commands and the keys.
 */
export function box(info: SplashInfo, width: number, mode: ColorMode, shown = 1): string[] {
  const border = fg(mix(BLACK, SILVER, 0.45), mode);
  const pad = " ".repeat(PAD);
  const inner = width - 2;
  const row = (parts: [string, RGB][]) => {
    const used = parts.reduce((n, [t]) => n + [...t].length, 0);
    const body = parts.map(([t, c]) => `${fg(c, mode)}${t}`).join("");
    return `${pad}${border}│${body}${" ".repeat(Math.max(0, inner - used))}${border}│${RESET}`;
  };
  const typed = (text: string) => [...text].slice(0, Math.round(shown * [...text].length)).join("");
  const help: [string, RGB][][] = [
    [[" Kommandon".padEnd(RIGHT_AT), TEXT_2], ["Under mötet", TEXT_2]],
    ...HELP.commands.map(([name, what], i): [string, RGB][] => {
      const [key, does] = HELP.keys[i] ?? ["", ""];
      return [
        [` ${name.padEnd(NAME_W)}`, TEXT_2],
        [what.padEnd(RIGHT_AT - 1 - NAME_W), TEXT_3],
        [key.padEnd(KEY_W), SKY],
        [does, TEXT_3],
      ];
    }),
  ];
  return [
    `${pad}${border}╭${"─".repeat(inner)}╮${RESET}`,
    row([[` ${typed(info.tagline)}`, TEXT_2]]),
    row([[` ${typed(info.version)}`, TEXT_3]]),
    row([]),
    ...help.map((r) => (shown >= 1 ? row(r) : row([]))),
    `${pad}${border}╰${"─".repeat(inner)}╯${RESET}`,
  ];
}

/** The two lines of the smaller box, for the text header. */
function smallBox(info: SplashInfo, mode: ColorMode): string[] {
  const lines: [string, RGB][] = [
    [info.tagline, TEXT_2],
    [info.version, TEXT_3],
    ["viska --help visar alla kommandon", TEXT_3],
  ];
  const width = Math.max(...lines.map(([t]) => [...t].length)) + 4;
  const border = fg(mix(BLACK, SILVER, 0.45), mode);
  const pad = " ".repeat(PAD);
  return [
    `${pad}${border}╭${"─".repeat(width - 2)}╮${RESET}`,
    ...lines.map(([t, c]) => `${pad}${border}│${fg(c, mode)} ${t.padEnd(width - 3)}${border}│${RESET}`),
    `${pad}${border}╰${"─".repeat(width - 2)}╯${RESET}`,
  ];
}

/** For windows too narrow for the mark: the name in bold white, then a small box. */
export function header(info: SplashInfo, mode: ColorMode): string {
  return [`${" ".repeat(PAD)}\x1b[1m${fg(WHITE, mode)}viska${RESET}`, ...smallBox(info, mode)].join("\n") + "\n";
}

/** Everything the splash shows at t: the mark, a blank line, and the box once the mark has settled. */
export function lines(info: SplashInfo, mode: ColorMode, t: number): string[] {
  const typed = t >= TOTAL ? 1 : Math.min(1, Math.max(0, (t - END) / 0.45));
  return [...toAnsi(frame(t), mode), "", ...box(info, MARK_COLS, mode, typed)];
}
export const TOTAL = END + 0.45;
/**
 * How many of those lines the animation redraws in place: the mark, the blank line and the box's top with the
 * tagline and version. The commands and the keys are printed once below it, so the part that moves fits a
 * 24-row window (Terminal.app's default) and redrawing never has to reach above a scrolled-off top.
 */
export const ANIMATED = (rows: string[]) => rows.length - (HELP.commands.length + 3);

export async function playSplash(info: SplashInfo, opts: { animate: boolean }): Promise<void> {
  const out = process.stdout;
  const mode = colorMode(process.env);
  if (!out.isTTY || !mode) {
    out.write(`viska  ${info.version}\n${info.tagline}\nviska --help visar alla kommandon\n`);
    return;
  }
  if (!fits(out.columns || 80)) {
    out.write(header(info, mode));
    return;
  }
  const all = lines(info, mode, TOTAL);
  const height = ANIMATED(all);
  const draw = (t: number, first: boolean) =>
    out.write(
      (first ? "" : `\x1b[${height}F`) +
        lines(info, mode, t)
          .slice(0, height)
          .map((l) => `${l}\x1b[K`)
          .join("\n") +
        "\n",
    );
  const rest = () => out.write(`${all.slice(height).join("\n")}\n`);
  // Too few rows to redraw in place: the last frame, printed once.
  if (opts.animate && (out.rows || 24) < height + 1) opts = { animate: false };

  out.write("\x1b[?25l"); // no cursor while drawing
  const restore = () => out.write("\x1b[?25h\x1b[0m");
  process.once("exit", restore);
  if (!opts.animate) {
    draw(TOTAL, true);
    rest();
    restore();
    return;
  }
  const stdin = process.stdin;
  const raw = stdin.isTTY;
  await new Promise<void>((resolve) => {
    let done = false;
    let first = true;
    const startAt = performance.now();
    const finish = () => {
      if (done) return;
      done = true;
      clearInterval(timer);
      draw(TOTAL, first);
      rest();
      if (raw) {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.off("data", onKey);
      }
      resolve();
    };
    const onKey = (key: Buffer) => {
      if (key[0] === 3) {
        restore();
        process.exit(130); // Ctrl-C
      }
      finish();
    };
    if (raw) {
      stdin.setRawMode(true);
      stdin.resume();
      stdin.on("data", onKey);
    }
    const tick = () => {
      const t = (performance.now() - startAt) / 1000;
      if (t >= TOTAL) return finish();
      draw(t, first);
      first = false;
    };
    const timer = setInterval(tick, 1000 / FPS);
    tick();
  });
  restore();
}
