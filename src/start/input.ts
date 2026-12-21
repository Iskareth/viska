// One line of text in raw mode: typed, pasted, or spoken. ↵ gives the text, esc gives null, backspace removes a
// character. Tab talks instead of typing (src/start/dictate.ts): tab starts, tab or ↵ stops, esc throws it away,
// and what KB-Whisper heard lands at the end of the line, to fix or send with ↵. A long text shows its end on one
// line, so the screen never wraps.

import { meterLevel } from "../audio/pcm.js";
import { COLORS, dim, keys, paint, width } from "../ui/term.js";
import type { Dictator, Listener } from "./dictate.js";

/** What a chunk of input does to the text: new text, done, cancelled, or talk instead. Pure, for tests. */
export function applyKeys(text: string, chunk: string): { text: string; done: boolean; cancel: boolean; talk: boolean } {
  const out = (t: string, o: Partial<{ done: boolean; cancel: boolean; talk: boolean }> = {}) => ({
    text: t,
    done: false,
    cancel: false,
    talk: false,
    ...o,
  });
  if (chunk === "\x03" || chunk === "\x1b") return out(text, { cancel: true });
  if (chunk === "\t") return out(text, { talk: true });
  if (chunk.startsWith("\x1b[") || chunk.startsWith("\x1bO")) return out(text); // arrows and the like
  let t = text;
  for (const ch of chunk) {
    if (ch === "\r" || ch === "\n") return out(t, { done: true });
    if (ch === "\x7f" || ch === "\b") t = [...t].slice(0, -1).join("");
    else if (ch === "\x15") t = ""; // ctrl-u
    else if (ch === "\t") t += " "; // a tab inside pasted text
    else if (ch >= " ") t += ch;
  }
  return out(t);
}

/** The visible line: the prompt and the end of the text that fits. */
export function visible(prompt: string, text: string, cols: number): string {
  const room = Math.max(10, cols - width(prompt) - 2);
  const chars = [...text];
  return `${prompt}${chars.length > room ? `…${chars.slice(-(room - 1)).join("")}` : text}`;
}

const BARS = "▁▂▃▄▅▆▇█";
const clockOf = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export type LineState =
  | { mode: "type"; text: string; notice: string | null }
  | { mode: "listen"; text: string; seconds: number; level: number; started: boolean }
  | { mode: "write"; text: string };

/** The line as drawn, in each state. Pure, for tests. */
export function lineView(prompt: string, s: LineState, cols: number): string {
  if (s.mode === "listen") {
    if (!s.started) return `${prompt}${dim("Startar mikrofonen…")}`;
    const bar = BARS[Math.min(BARS.length - 1, Math.floor(meterLevel(s.level) * BARS.length))] ?? BARS[0];
    return `${prompt}${paint("●", COLORS.rec)} Lyssnar ${clockOf(s.seconds)} ${paint(bar as string, COLORS.ok)}  ${dim("tab eller ↵ klar · esc ångra")}`;
  }
  if (s.mode === "write") return `${prompt}${dim("Skriver ut…")}`;
  if (!s.notice) return visible(prompt, s.text, cols);
  const note = `  ${dim(s.notice)}`;
  return `${visible(prompt, s.text, Math.max(20, cols - width(note)))}${note}`;
}

/** Where keys come from and where the line goes: the terminal, or a test. */
export type LineIO = {
  onKeys: (on: (chunk: string) => void) => () => void;
  write: (s: string) => void;
  cols: () => number;
  /** Swallows keys while Viska is busy (so a stray ↵ doesn't start a recording); ctrl-c still quits. */
  hold?: () => () => void;
};

export const terminalIO: LineIO = {
  onKeys: keys,
  write: (s) => process.stdout.write(s),
  cols: () => process.stdout.columns || 80,
  hold: () =>
    keys((k) => {
      if (k === "\x03") {
        process.stdout.write("\n");
        process.exit(130);
      }
    }),
};

export type LineOptions = { dictation?: Dictator | null; io?: LineIO };

/** One line, typed or spoken; null if the user cancelled (esc or ctrl-c). */
export function readLine(prompt: string, opts: LineOptions = {}): Promise<string | null> {
  const io = opts.io ?? terminalIO;
  const dictation = opts.dictation ?? null;
  return new Promise((resolve) => {
    let state: LineState = { mode: "type", text: "", notice: null };
    let noticeTimer: NodeJS.Timeout | null = null;
    let meter: NodeJS.Timeout | null = null;
    let listener: Listener | null = null;
    const draw = () => io.write(`\r\x1b[K${lineView(prompt, state, io.cols())}`);
    const notify = (notice: string) => {
      state = { mode: "type", text: state.text, notice };
      if (noticeTimer) clearTimeout(noticeTimer);
      noticeTimer = setTimeout(() => {
        if (state.mode === "type") {
          state = { ...state, notice: null };
          draw();
        }
      }, 3500);
      draw();
    };
    const finish = (value: string | null) => {
      stop();
      if (meter) clearInterval(meter);
      if (noticeTimer) clearTimeout(noticeTimer);
      io.write("\n");
      resolve(value === null ? null : value.trim());
    };
    const startTalking = () => {
      const why = dictation ? dictation.missing() : "Prata in: inte tillgängligt här";
      if (!dictation || why) return notify(why ?? "");
      listener = dictation.listen();
      state = { mode: "listen", text: state.text, seconds: 0, level: 0, started: false };
      meter = setInterval(() => {
        if (state.mode !== "listen" || !listener) return;
        const problem = listener.problem();
        if (problem) {
          if (meter) clearInterval(meter);
          void listener.cancel();
          listener = null;
          return notify(problem);
        }
        state = { ...state, seconds: listener.seconds(), level: listener.level(), started: listener.started() };
        draw();
      }, 100);
      draw();
    };
    const stopTalking = async (keep: boolean) => {
      const l = listener;
      listener = null;
      if (meter) clearInterval(meter);
      if (!l) return;
      if (!keep) {
        await l.cancel();
        return notify("Ångrat");
      }
      state = { mode: "write", text: state.text };
      draw();
      try {
        const heard = await l.stop();
        if (state.mode !== "write") return; // cancelled while writing
        if (!heard) return notify("Hörde inget");
        const text = state.text.trim() ? `${state.text.trimEnd()} ${heard}` : heard;
        state = { mode: "type", text, notice: null };
        draw();
      } catch (e) {
        if (state.mode === "write") notify((e as Error).message);
      }
    };
    draw();
    const stop = io.onKeys((chunk) => {
      if (state.mode === "listen") {
        if (chunk === "\x03") {
          void listener?.cancel();
          return finish(null);
        }
        if (chunk === "\t" || chunk === "\r" || chunk === "\n") void stopTalking(true);
        else if (chunk === "\x1b") void stopTalking(false);
        return;
      }
      if (state.mode === "write") {
        if (chunk === "\x03") finish(null);
        return;
      }
      const r = applyKeys(state.text, chunk);
      if (r.cancel) return finish(null);
      if (r.done) {
        // Text and ↵ in one chunk (pasted, or a dictation app): show it before moving on.
        state = { mode: "type", text: r.text, notice: null };
        draw();
        return finish(r.text);
      }
      if (r.talk) return startTalking();
      state = { mode: "type", text: r.text, notice: state.notice };
      draw();
    });
  });
}
