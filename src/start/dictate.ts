// Talking instead of typing, on Viska's text lines (src/start/input.ts): the microphone through ffmpeg, the same
// one the meetings use, and KB-Whisper through whisper-server on 127.0.0.1, so the audio never leaves the Mac.
// The server starts at the first tab and loads its model while the user talks; it stays up for the next line and is
// stopped before a meeting starts its own. KB-Whisper large when it is installed (it gets names right more
// often), else small; VISKA_DICTATION_MODEL picks one.

import { existsSync } from "node:fs";
import { allZero, rms, seconds } from "../audio/pcm.js";
import { type Source, type SourceEvents, startSource } from "../audio/sources.js";
import { type Config, type ModelName, modelPath } from "../config.js";
import { clean } from "../meeting/transcript.js";
import { find } from "../tools.js";
import { Transcriber } from "../transcribe/server.js";

/** One turn of talking: a live level, then the text. */
export interface Listener {
  /** True once the microphone sends sound. */
  started(): boolean;
  seconds(): number;
  /** The latest level, 0–1 (root mean square). */
  level(): number;
  /** Why it stopped by itself, if it did (the microphone failed). */
  problem(): string | null;
  /** Stops listening and returns what was said ("" if nothing). Throws with a reason the user can act on. */
  stop(): Promise<string>;
  cancel(): Promise<void>;
}

export interface Dictator {
  /** Why talking can't work here, or null when it can. */
  missing(): string | null;
  listen(): Listener;
  close(): Promise<void>;
}

/** Turns speech into text: whisper-server, or a stand-in in tests. */
export interface SpeechToText {
  start(): Promise<void>;
  transcribe(pcm: Buffer): Promise<string>;
  stop(): Promise<void>;
}

export type DictationParts = {
  /** Starts the microphone; ffmpeg in real life. */
  source: (on: SourceEvents) => Source;
  speech: SpeechToText;
  /** Why it can't work, checked at each tab: a missing program or model. */
  missing: () => string | null;
};

/** Less than this is a slip of the finger, not speech. */
const MIN_SECONDS = 0.4;
/** Longer than this is cut: a line of text, not a meeting. */
export const MAX_SECONDS = 180;

export class Dictation implements Dictator {
  private starting: Promise<void> | null = null;

  constructor(private parts: DictationParts) {}

  missing() {
    return this.parts.missing();
  }

  /** Starts whisper-server once; later calls wait for the same start. */
  private warm(): Promise<void> {
    if (!this.starting) {
      this.starting = this.parts.speech.start();
      this.starting.catch(() => {
        this.starting = null; // try again at the next tab
      });
    }
    return this.starting;
  }

  listen(): Listener {
    const server = this.warm();
    server.catch(() => {});
    const chunks: Buffer[] = [];
    let bytes = 0;
    let level = 0;
    let problem: string | null = null;
    let stopped = false;
    const max = MAX_SECONDS * 32_000;
    const source = this.parts.source({
      data: (b) => {
        if (stopped || bytes >= max) return;
        chunks.push(b);
        bytes += b.length;
        level = rms(b);
      },
      ended: (why) => {
        if (!stopped) problem = `Mikrofonen: ${why}`;
      },
    });
    const halt = async () => {
      stopped = true;
      await source.stop();
    };
    return {
      started: () => bytes > 0,
      seconds: () => seconds(bytes),
      level: () => level,
      problem: () => problem,
      cancel: halt,
      stop: async () => {
        await halt();
        const pcm = Buffer.concat(chunks);
        if (seconds(pcm.length) < MIN_SECONDS) return "";
        if (allZero(pcm))
          throw new Error("Mikrofonen ger bara tystnad: ge terminalen tillgång under Integritet och säkerhet → Mikrofon");
        try {
          await server;
        } catch (e) {
          throw new Error(`KB-Whisper startade inte: ${(e as Error).message}`);
        }
        const text = await this.parts.speech.transcribe(pcm);
        return clean(text) ?? "";
      },
    };
  }

  async close() {
    if (!this.starting) return;
    try {
      await this.starting;
    } catch {
      return;
    }
    await this.parts.speech.stop();
  }
}

/** Which KB-Whisper to talk with: VISKA_DICTATION_MODEL, else large if it's there, else small. */
export function dictationModel(env = process.env, exists = existsSync): ModelName | null {
  const wanted = env.VISKA_DICTATION_MODEL;
  if (wanted === "small" || wanted === "large") return exists(modelPath(wanted)) ? wanted : null;
  if (exists(modelPath("large"))) return "large";
  return exists(modelPath("small")) ? "small" : null;
}

/** Dictation with the Mac's microphone and whisper-server, logging to `log`. */
export function macDictation(config: Config, log: string): Dictation {
  const model = dictationModel();
  const ffmpeg = find("ffmpeg");
  const server = find("whisper-server");
  const speech = new Transcriber(server ?? "whisper-server", model ? modelPath(model) : "", log, config.vocabulary);
  return new Dictation({
    source: (on) => startSource("Du", { ffmpeg: ffmpeg ?? "ffmpeg", audiotee: "" }, config.mic, log, on),
    speech,
    missing: () =>
      !process.env.VISKA_FAKE && !ffmpeg
        ? "Prata in: ffmpeg saknas (viska installera)"
        : !server
          ? "Prata in: whisper-server saknas (viska installera)"
          : !model
            ? "Prata in: KB-Whisper saknas (viska installera)"
            : null,
  });
}
