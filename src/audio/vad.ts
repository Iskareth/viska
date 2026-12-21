// Cuts a stream of audio into utterances at the pauses, so each one can be transcribed as soon as the person
// stops talking. Energy-based: a frame is speech when it's clearly louder than the room's own noise, which the
// segmenter keeps measuring. Simple on purpose; it runs on two tracks at once for a whole meeting.

import { BYTES_PER_SAMPLE, rms, SAMPLE_RATE } from "./pcm.js";

const FRAME = (SAMPLE_RATE / 50) * BYTES_PER_SAMPLE; // 20 ms
const FRAME_S = 0.02;

export type Utterance = { start: number; end: number; pcm: Buffer };

export type VadOptions = {
  /** Quietest level that can count as speech, whatever the room. */
  minLevel: number;
  /** How much louder than the room's noise speech must be. */
  overNoise: number;
  /** A pause this long ends an utterance (seconds). */
  pause: number;
  /** Shorter utterances are dropped: coughs, clicks (seconds). */
  minLength: number;
  /** Longer ones are cut, so text keeps flowing in a long monologue (seconds). */
  maxLength: number;
  /** Audio kept from just before speech starts, so the first syllable isn't lost (seconds). */
  preroll: number;
};

export const DEFAULTS: VadOptions = {
  minLevel: 0.006,
  overNoise: 3,
  pause: 0.6,
  minLength: 0.5,
  maxLength: 12,
  preroll: 0.25,
};

export class Segmenter {
  private opts: VadOptions;
  private carry = Buffer.alloc(0);
  private frames = 0; // frames seen, for timestamps
  private noise = 0.002;
  private recent: Buffer[] = []; // frames before speech, for the preroll
  private voiced: boolean[] = []; // the last five frames, speech or not
  private current: Buffer[] | null = null;
  private startFrame = 0;
  private lead = 0; // frames of preroll at the start of the current utterance
  private silent = 0; // frames of silence since the last speech
  /** The level of the last frame, for the meter. */
  level = 0;

  constructor(
    private emit: (u: Utterance) => void,
    opts: Partial<VadOptions> = {},
  ) {
    this.opts = { ...DEFAULTS, ...opts };
  }

  push(pcm: Buffer) {
    let buf = this.carry.length ? Buffer.concat([this.carry, pcm]) : pcm;
    let off = 0;
    while (buf.length - off >= FRAME) {
      this.frame(buf.subarray(off, off + FRAME));
      off += FRAME;
    }
    this.carry = Buffer.from(buf.subarray(off));
    buf = Buffer.alloc(0);
  }

  /** The end of the stream: whatever is being said is let go. */
  flush() {
    if (this.current) this.finish(this.silent);
  }

  private frame(f: Buffer) {
    const level = rms(f);
    this.level = level;
    const speech = level > Math.max(this.opts.minLevel, this.noise * this.opts.overNoise);
    // The room's noise: follows quiet quickly, and loud only between utterances, so a long stretch of someone
    // talking never turns into "noise".
    if (level < this.noise) this.noise = this.noise * 0.9 + level * 0.1;
    else if (!this.current) this.noise = this.noise * 0.995 + level * 0.005;
    this.voiced.push(speech);
    if (this.voiced.length > 5) this.voiced.shift();
    const copy = Buffer.from(f);

    if (!this.current) {
      this.recent.push(copy);
      const keep = Math.round(this.opts.preroll / FRAME_S) + 5;
      if (this.recent.length > keep) this.recent.shift();
      // Three speech frames out of the last five: someone has started talking.
      if (this.voiced.filter(Boolean).length >= 3) {
        this.current = [...this.recent];
        this.lead = Math.min(this.recent.length, Math.round(this.opts.preroll / FRAME_S));
        this.current = this.current.slice(-this.lead - 3);
        this.startFrame = this.frames + 1 - this.current.length;
        this.recent = [];
        this.silent = 0;
      }
    } else {
      this.current.push(copy);
      this.silent = speech ? 0 : this.silent + 1;
      if (this.silent * FRAME_S >= this.opts.pause) this.finish(this.silent);
      else if (this.current.length * FRAME_S >= this.opts.maxLength) this.finish(0);
    }
    this.frames++;
  }

  private finish(trailingSilence: number) {
    const frames = this.current ?? [];
    this.current = null;
    // Keep a little of the pause at the end; drop the rest.
    const keep = frames.length - Math.max(0, trailingSilence - Math.round(0.2 / FRAME_S));
    const used = frames.slice(0, keep);
    const length = used.length * FRAME_S;
    // Only the speech counts towards the minimum: not the preroll before it or the pause after it.
    const speech = (frames.length - this.lead - trailingSilence) * FRAME_S;
    if (speech >= this.opts.minLength) {
      const start = this.startFrame * FRAME_S;
      this.emit({ start, end: start + length, pcm: Buffer.concat(used) });
    }
    this.lead = 0;
    this.silent = 0;
    this.voiced = [];
  }
}
