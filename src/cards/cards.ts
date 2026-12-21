// The live cards. Viska sends the conversation to Claude a few lines at a time and shows what comes back:
//   Fråga   a question the user could ask now
//   Svar    an answer to something the client just asked
//   Ta upp  something worth mentioning now
// It asks at most every 20 seconds, or straight away when the client asks a question, and lets at most one new
// card through every 30 seconds unless it answers that question. Cards that repeat an earlier one are dropped.
// With an agenda (src/agenda), Claude also says which items the talk has covered ("done"), a card can be a nudge
// for an open item ("agenda": its id), and Viska itself warns about the musts still open before the planned end.

import { type Agenda, AGENDA_LABEL, markDone, openItems } from "../agenda/agenda.js";
import { clock, type Line, merge, overlap } from "../meeting/transcript.js";
import type { Asker } from "./claude.js";

export type CardKind = "fråga" | "svar" | "ta upp";
/** text: the headline, about eight words, answer first. detail: what to actually say or ask, shown under the
 * newest card. why: why it came up, on d. at: the meeting's time in seconds. */
export type Card = { kind: CardKind; text: string; detail: string; why: string; at: number; agenda?: string };

/** As shown in the live view, and as written in the transcript. */
export const LABEL: Record<CardKind, string> = { fråga: "FRÅGA", svar: "SVAR", "ta upp": "TA UPP" };
export const NAME: Record<CardKind, string> = { fråga: "Fråga", svar: "Svar", "ta upp": "Ta upp" };

const kindOf = (k: unknown): CardKind | null => {
  const s = String(k ?? "")
    .toLowerCase()
    .replace(/[_-]/g, " ")
    .trim();
  return s === "fråga" || s === "fraga" ? "fråga" : s === "svar" ? "svar" : s === "ta upp" ? "ta upp" : null;
};

/** Keeps a card glanceable: at most ten words, cut with an ellipsis. */
export const short = (text: string, words = 10) => {
  const w = text.trim().split(/\s+/);
  return w.length <= words ? w.join(" ") : `${w.slice(0, words).join(" ")}…`;
};

type Reply = { cards?: { kind?: unknown; text?: unknown; detail?: unknown; why?: unknown; agenda?: unknown }[]; done?: unknown };

const replyJson = (reply: string): Reply | null => {
  const from = reply.indexOf("{");
  const to = reply.lastIndexOf("}");
  if (from < 0 || to <= from) return null;
  try {
    return JSON.parse(reply.slice(from, to + 1));
  } catch {
    return null;
  }
};

const agendaId = (v: unknown) => (typeof v === "string" && /^a\d{1,2}$/.test(v.trim()) ? v.trim() : null);

/** Claude's reply as cards (without times). Anything that isn't the expected JSON gives none. */
export function parseCards(reply: string): Omit<Card, "at">[] {
  const data = replyJson(reply);
  if (!data || !Array.isArray(data.cards)) return [];
  return data.cards.flatMap((c) => {
    const kind = kindOf(c?.kind);
    const text = typeof c?.text === "string" ? c.text.trim() : "";
    if (!kind || !text) return [];
    const str = (v: unknown, words: number) => (typeof v === "string" ? short(v, words) : "");
    const ref = agendaId(c.agenda);
    return [{ kind, text: short(text), detail: str(c.detail, 24), why: str(c.why, 14), ...(ref ? { agenda: ref } : {}) }];
  });
}

/** The agenda items the reply says the talk has covered: ids like "a2". */
export function parseDone(reply: string): string[] {
  const data = replyJson(reply);
  return Array.isArray(data?.done) ? data.done.flatMap((d) => agendaId(d) ?? []) : [];
}

/** What Claude gets for one update: the new lines with their times, and whether the client just asked. */
export function updateText(lines: Line[], question: boolean): string {
  const turns = merge(lines);
  const from = turns[0]?.start ?? 0;
  const to = turns.at(-1)?.end ?? from;
  const body = turns.map((l) => `${l.who}: ${l.text}`).join("\n");
  return `[${clock(from)}–${clock(to)}]\n${body}${question ? "\n\n(Kunden ställde just en fråga.)" : ""}`;
}

const isQuestion = (l: Line) => l.who === "Kund" && /\?\s*$/.test(l.text);

export type CardsOptions = {
  /** Seconds between updates when nobody asks anything. */
  askEvery: number;
  /** Seconds between new cards, unless a card answers a question. */
  cardGap: number;
  /** Cards on screen. */
  keep: number;
  /** Seconds before a slow reply is shown as a problem. */
  slow: number;
  /** The agenda, when there is one: Claude's "done" ticks it off, and its musts are warned about near the end. */
  agenda: Agenda | null;
  /** When the meeting is planned to end, in seconds from its start (the calendar or the agenda), if known. */
  endsAt: number | null;
};
const DEFAULTS: CardsOptions = { askEvery: 20, cardGap: 30, keep: 3, slow: 60, agenda: null, endsAt: null };

/** How long before the planned end Viska warns about open musts: ten minutes, or a quarter of a short meeting. */
export const warnBefore = (endsAt: number) => Math.min(600, Math.max(60, endsAt / 4));

export class Cards {
  /** Newest first, at most `keep`. */
  shown: Card[] = [];
  /** Every card that got through, for the meeting's files. */
  readonly all: Card[] = [];
  /** Set when Claude can't be reached; the meeting goes on without cards. */
  stopped: string | null = null;
  private sent = new WeakSet<Line>();
  private busySince: number | null = null;
  private lastAsk = Number.NEGATIVE_INFINITY;
  private lastCard = Number.NEGATIVE_INFINITY;
  private warned = false;
  private opts: CardsOptions;

  constructor(
    private claude: Asker,
    opts: Partial<CardsOptions> = {},
  ) {
    this.opts = { ...DEFAULTS, ...opts };
  }

  /** The first message: who the meeting is with. Also shows early whether Claude answers at all. */
  async begin(intro: string): Promise<void> {
    await this.turn(intro, 0, false);
  }

  /** A problem line for the live view, or null. */
  problem(now: number): string | null {
    if (this.stopped) return this.stopped;
    if (this.busySince !== null && now - this.busySince > this.opts.slow) return "Korten väntar på svar från Claude.";
    return null;
  }

  /**
   * Called about once a second with the meeting's time and its lines so far (echoes already dropped). Sends the
   * lines Claude hasn't seen when it's time: a client question, or `askEvery` seconds since the last update.
   */
  tick(now: number, lines: Line[]): Promise<void> {
    this.warnIfLate(now);
    if (this.busySince !== null || this.stopped) return Promise.resolve();
    const fresh = lines.filter((l) => !this.sent.has(l));
    if (!fresh.length) return Promise.resolve();
    const question = fresh.some(isQuestion);
    if (!question && now - this.lastAsk < this.opts.askEvery) return Promise.resolve();
    for (const l of fresh) this.sent.add(l);
    this.lastAsk = now;
    return this.turn(updateText(fresh, question), now, question);
  }

  private async turn(text: string, now: number, question: boolean) {
    this.busySince = now;
    try {
      const reply = await this.claude.ask(text);
      if (this.opts.agenda) markDone(this.opts.agenda, parseDone(reply), now);
      for (const c of parseCards(reply)) {
        // A nudge for an item that is already covered is late: drop it.
        if (c.agenda && this.opts.agenda?.items.find((i) => i.id === c.agenda)?.done) continue;
        this.offer({ ...c, at: now }, question);
      }
    } catch (e) {
      this.stopped = `Inga fler kort: ${short((e as Error).message, 12)}`;
    } finally {
      this.busySince = null;
    }
  }

  /** Once, near the planned end: the musts still open, as a card that skips the queue. */
  private warnIfLate(now: number) {
    const { agenda, endsAt } = this.opts;
    if (this.warned || !agenda || endsAt === null || now < endsAt - warnBefore(endsAt)) return;
    this.warned = true;
    const open = openItems(agenda).filter((i) => i.must);
    if (!open.length) return;
    const left = Math.max(1, Math.round((endsAt - now) / 60));
    const card: Card = {
      kind: "ta upp",
      text: short(`Kvar: ${open.map((i) => i.text).join(", ")}`),
      detail: short(open.map((i) => `${AGENDA_LABEL[i.kind]}: ${i.text}`).join(" · "), 24),
      why: `Ungefär ${left} min kvar enligt planen.`,
      at: now,
      agenda: open[0]?.id ?? "",
    };
    this.offer(card, false, true);
  }

  private offer(card: Card, answersQuestion: boolean, force = false) {
    const repeat = this.all.some((c) => overlap(c.text, card.text) >= 0.6);
    const tooSoon = card.at - this.lastCard < this.opts.cardGap && !(answersQuestion && card.kind === "svar");
    if (!force && (repeat || tooSoon)) return;
    this.all.push(card);
    this.shown = [card, ...this.shown].slice(0, this.opts.keep);
    this.lastCard = card.at;
  }

  /** x in the live view: the newest card goes away. */
  dismiss() {
    this.shown = this.shown.slice(1);
  }
}
