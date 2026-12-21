// One recorded meeting: both tracks from start to stop, cut at the pauses, transcribed as it goes, saved in
// its own folder:
//   du.wav, kund.wav     the two tracks, 16 kHz mono
//   transkript.md        the conversation, rewritten as lines arrive (and replaced by the clean pass afterwards),
//                        with the cards Viska showed at the end
//   möte.json            length, marks, the area, the contact, internal or external, the focus, the cards
//   kort-underlag.md     what the cards were told (written by the cards, when they're on)
//   agenda.md            the user's agenda with what was covered, when there was one
//   logg.txt             what audiotee, ffmpeg, whisper.cpp and Claude Code had to say
// The audio never leaves the machine. With the cards on, the text goes to Claude on the user's subscription.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { allZero, meterLevel, seconds } from "../audio/pcm.js";
import { type Source, startSource } from "../audio/sources.js";
import { Segmenter, type Utterance } from "../audio/vad.js";
import { WavWriter } from "../audio/wav.js";
import { type Agenda, agendaMarkdown } from "../agenda/agenda.js";
import { type Card, NAME } from "../cards/cards.js";
import type { Transcriber } from "../transcribe/server.js";
import { clean, clock, isEcho, type Line, type Mark, merge, type Speaker, toMarkdown } from "./transcript.js";

const SPEAKERS: Speaker[] = ["Du", "Kund"];

/** What's kept about a meeting besides the audio and the text, in möte.json. */
export type MeetingInfo = {
  title: string;
  length: number;
  marks: Mark[];
  /** The area the meeting belongs to (its folder is in that area's möten/). */
  area?: string;
  /** The contact's name, and its file's name in the area's kontakter/, when one was chosen. */
  client?: string;
  clientSlug?: string;
  /** "intern" or "extern", when known. */
  meetingKind?: string;
  /** What the user said he wants from the call. */
  focus?: string;
  /** The calendar event the meeting was, if any. */
  event?: string;
  cards?: Card[];
  /** The user's agenda, with what the call covered. */
  agenda?: Agenda;
  /** For a transcript brought in with viska importera: the file it came from. */
  imported?: string;
  prototypes?: PrototypeRecord[];
};

/** A prototype built during the meeting: where it is and how it went. */
export type PrototypeRecord = { idea: string; slug: string; branch: string; dir: string; state: string; message: string };

const NAME_OF = { "ta upp": "Ta upp", visa: "Visa", fråga: "Fråga", beslut: "Beslut" } as const;

const cardLine = (c: Card) =>
  `- [${clock(c.at)}] ${NAME[c.kind]}: ${c.text}${c.detail ? ` ${c.detail}` : ""}${c.why ? ` _(${c.why})_` : ""}`;

export function saveTranscript(dir: string, info: MeetingInfo, lines: Line[], note: string) {
  const meta = [
    `Längd: ${clock(info.length)}`,
    ...(info.client ? [`Med: ${info.client}${info.meetingKind ? ` (${info.meetingKind === "intern" ? "internt" : "externt"})` : ""}`] : []),
    ...(info.focus ? [`Fokus: ${info.focus}`] : []),
    note,
    "Du = mikrofonen, Kund = datorns ljud (de andra i samtalet)",
  ];
  const cards = info.cards?.length ? ["", "## Kort under mötet", "", ...info.cards.map(cardLine), ""] : [];
  const agenda = info.agenda?.items.length
    ? ["", "## Agenda", "", ...info.agenda.items.map((i) => `- ${i.done ? `✓ [${clock(i.doneAt ?? 0)}]` : "○"} ${NAME_OF[i.kind]}: ${i.text}${i.must ? " (måste)" : ""}`), ""]
    : [];
  writeFileSync(join(dir, "transkript.md"), [toMarkdown(info.title, meta, lines, info.marks), ...cards, ...agenda].join("\n"));
}
/** How long the computer may be completely silent before Viska says it hears nothing from the call. */
const QUIET_HINT_S = 20;

export const stamp = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}`;
};

export type MeetingOptions = {
  meetingsDir: string;
  mic: string;
  tools: { ffmpeg: string; audiotee: string };
  transcriber: Transcriber;
  /** The area's id. */
  area?: string;
  /** The contact, when one was chosen. */
  client?: { name: string; slug: string };
  meetingKind?: string | null;
  focus?: string | null;
  event?: string | null;
  now?: () => Date;
};

export class Meeting {
  readonly dir: string;
  readonly startedAt: Date;
  lines: Line[] = [];
  marks: Mark[] = [];
  /** Things the person should know about: a track that stopped, no sound from the call. */
  problems: string[] = [];
  /** The cards shown so far; the cards fill this in. */
  cards: Card[] = [];
  /** Prototypes built during the meeting (src/proto). */
  prototypes: PrototypeRecord[] = [];
  /** The user's agenda; the cards tick it off as the call goes. */
  agenda: Agenda | null = null;
  private wav: Record<Speaker, WavWriter>;
  private seg: Record<Speaker, Segmenter>;
  private sources: Source[] = [];
  private pending: Promise<void>[] = [];
  private everHeardCall = false;
  private stopped = false;
  readonly log: string;

  constructor(private opts: MeetingOptions) {
    this.startedAt = (opts.now ?? (() => new Date()))();
    // Two meetings started in the same minute get their own folders: "… 1400", "… 1400-2".
    const base = join(opts.meetingsDir, stamp(this.startedAt));
    let dir = base;
    for (let n = 2; existsSync(dir); n++) dir = `${base}-${n}`;
    this.dir = dir;
    mkdirSync(this.dir, { recursive: true });
    this.log = join(this.dir, "logg.txt");
    this.wav = { Du: new WavWriter(join(this.dir, "du.wav")), Kund: new WavWriter(join(this.dir, "kund.wav")) };
    this.seg = {
      Du: new Segmenter((u) => this.heard("Du", u)),
      Kund: new Segmenter((u) => this.heard("Kund", u)),
    };
  }

  start() {
    for (const who of SPEAKERS) {
      this.sources.push(
        startSource(who, this.opts.tools, this.opts.mic, this.log, {
          data: (pcm) => this.data(who, pcm),
          ended: (why) => this.problem(`${who === "Du" ? "Mikrofonen" : "Datorns ljud"} slutade spelas in. ${why}`),
        }),
      );
    }
  }

  /** Seconds recorded so far (the longer of the two tracks). */
  get elapsed() {
    return Math.max(seconds(this.wav.Du.length), seconds(this.wav.Kund.length));
  }

  /** Each track's level for the meters, 0–1. */
  get levels(): Record<Speaker, number> {
    return { Du: meterLevel(this.seg.Du.level), Kund: meterLevel(this.seg.Kund.level) };
  }

  get waiting() {
    return this.opts.transcriber.waiting;
  }

  mark() {
    this.marks.push({ at: this.elapsed });
    this.save();
  }

  /** Saves again, for when something besides the text changed (a new card). */
  touch() {
    this.save();
  }

  private data(who: Speaker, pcm: Buffer) {
    if (this.stopped) return;
    this.wav[who].write(pcm);
    this.seg[who].push(pcm);
    if (who === "Kund" && !this.everHeardCall) {
      if (!allZero(pcm)) this.everHeardCall = true;
      else if (seconds(this.wav.Kund.length) >= QUIET_HINT_S)
        this.problem(
          "Hör inget från datorn. Pågår samtalet? Annars behöver terminalen tillåtelse: Systeminställningar → Integritet och säkerhet → Skärm- och systemljudsinspelning.",
        );
    }
  }

  private problem(text: string) {
    if (!this.problems.includes(text)) this.problems.push(text);
  }

  private heard(who: Speaker, u: Utterance) {
    const job = this.opts.transcriber
      .transcribe(u.pcm)
      .then((raw) => {
        const text = clean(raw);
        if (!text) return;
        const line: Line = { who, start: u.start, end: u.end, text };
        const kund = this.lines.filter((l) => l.who === "Kund");
        if (who === "Du" && isEcho(line, kund)) return;
        if (who === "Kund") this.lines = this.lines.filter((l) => l.who === "Kund" || !isEcho(l, [line]));
        this.lines.push(line);
        this.lines.sort((a, b) => a.start - b.start);
        this.save();
      })
      .catch((e: Error) => this.problem(`Transkriberingen: ${e.message}`));
    this.pending.push(job);
  }

  private save() {
    const info: MeetingInfo = {
      title: `Möte ${stamp(this.startedAt)}${this.opts.client ? `: ${this.opts.client.name}` : ""}`,
      length: this.elapsed,
      marks: this.marks,
      ...(this.opts.area ? { area: this.opts.area } : {}),
      ...(this.opts.client ? { client: this.opts.client.name, clientSlug: this.opts.client.slug } : {}),
      ...(this.opts.meetingKind ? { meetingKind: this.opts.meetingKind } : {}),
      ...(this.opts.focus ? { focus: this.opts.focus } : {}),
      ...(this.opts.event ? { event: this.opts.event } : {}),
      ...(this.cards.length ? { cards: this.cards } : {}),
      ...(this.agenda?.items.length ? { agenda: { ...this.agenda, file: null } } : {}),
      ...(this.prototypes.length ? { prototypes: this.prototypes } : {}),
    };
    writeFileSync(join(this.dir, "möte.json"), `${JSON.stringify(info, null, 2)}\n`);
    if (this.agenda?.items.length) writeFileSync(join(this.dir, "agenda.md"), agendaMarkdown(this.agenda, clock));
    saveTranscript(this.dir, info, merge(this.lines), "Skrivet under mötet med KB-Whisper small");
  }

  /** Stops both tracks, lets the last words be transcribed, closes the files. */
  async stop() {
    this.stopped = true;
    await Promise.all(this.sources.map((s) => s.stop()));
    for (const who of SPEAKERS) this.seg[who].flush();
    await Promise.all(this.pending);
    for (const who of SPEAKERS) this.wav[who].close();
    this.save();
  }
}
