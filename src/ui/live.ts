// The view while a meeting is recorded. Made to sit in a narrow window beside the call and be read at a glance:
// the cards on top, newest first, then who said what, newest at the bottom. Nothing moves except new text, a
// new card and the two small level meters.
//
//   ● REC 03:41                      Du ━━━──  Kund ━━━━─
//   ──────────────────────────────────────────────────────
//   Agenda 2/6 · nästa: Beslut: Pilotstart 15 januari?
//    SVAR   Ja, Fortnox har ett öppet API.             nu
//   FRÅGA   Hur många offerter skriver ni i veckan? 02:10
//   ──────────────────────────────────────────────────────
//   Kund  …så det är mest småjobb på vardagarna.
//   Du    Hur många förfrågningar får ni i veckan?
//         …
//   ──────────────────────────────────────────────────────
//   m markera · x göm · d varför · q avsluta  ★ markerat 03:12
//
// With an agenda, a shows the whole list in place of the cards, and a digit ticks an item off by hand.

import { type Agenda, AGENDA_LABEL, agendaLine } from "../agenda/agenda.js";
import { type Card, LABEL } from "../cards/cards.js";
import { clock, type Line, merge, type Speaker } from "../meeting/transcript.js";
import { WHITE } from "../splash/color.js";
import { bold, CARD_COLORS, COLORS, chip, dim, PROTO_COLOR, paint, width, wrap } from "./term.js";

export type LiveState = {
  elapsed: number;
  levels: Record<Speaker, number>;
  lines: Line[];
  waiting: number;
  problems: string[];
  /** A short note in the footer: a mark made, the second q needed. */
  notice: string | null;
  /** The cards on screen, newest first, and whether the newest shows why. Null when the cards are off. */
  cards: { shown: Card[]; why: boolean } | null;
  /** A prototype being built or ready, shown above the cards. */
  proto?: { state: string; text: string; url: string | null; seconds: number } | null;
  /** While the user types what to prototype (after p): the text so far. */
  input?: string | null;
  /** Whether p (prototype) is offered: only in areas that build prototypes. */
  protoKey?: boolean;
  /** The agenda, and whether its whole list is shown (a) in place of the cards. */
  agenda?: { agenda: Agenda; list: boolean } | null;
};

/** "Agenda 2/6 · nästa:" quiet, the next item itself plain, so it reads at a glance. */
const styleAgendaLine = (line: string) => {
  const at = line.indexOf("nästa: ");
  return at < 0 ? dim(line) : `${dim(line.slice(0, at + 7))}${line.slice(at + 7)}`;
};

/** The agenda's whole list: a number to tick with, a mark, the kind and the text, one line each. */
export function renderAgendaList(a: Agenda, inner: number): string[] {
  return a.items.slice(0, 9).map((i, n) => {
    const mark = i.done ? paint("✓", COLORS.ok) : i.must ? paint("!", COLORS.warn) : dim("○");
    const text = cut(`${AGENDA_LABEL[i.kind]}: ${i.text}`, Math.max(10, inner - 6));
    return `${dim(String(n + 1))} ${mark}  ${i.done ? dim(text) : text}`;
  });
}

const PROTO_STATE: Record<string, string> = { förbereder: "Förbereder", bygger: "Bygger", startar: "Startar", klar: "Klar", fel: "Gick inte" };

/** The prototype's line: what it is doing, or where to open it. */
function renderProto(p: NonNullable<LiveState["proto"]>, inner: number): string[] {
  const label = chip("PROTOTYP", PROTO_COLOR, WHITE);
  const pad = " ".repeat(Math.max(1, 11 - width(label)));
  const right = p.state === "klar" || p.state === "fel" ? "" : dim(`${Math.floor(p.seconds / 60)}:${String(Math.floor(p.seconds % 60)).padStart(2, "0")}`);
  const what =
    p.state === "klar" && p.url
      ? bold(p.url.replace(/^https?:\/\//, ""))
      : `${PROTO_STATE[p.state] ?? p.state}: ${p.text}`;
  const room = inner - 11 - width(right) - 1;
  const text = width(what) > room ? `${[...p.text].slice(0, Math.max(5, room - 12)).join("")}…` : what;
  const line = `${label}${pad}${p.state === "klar" ? text : p.state === "fel" ? paint(text, COLORS.warn) : text}`;
  return [right ? `${line}${" ".repeat(Math.max(1, inner - width(line) - width(right)))}${right}` : line];
}

const meter = (level: number, who: Speaker) => {
  const n = Math.round(Math.max(0, Math.min(1, level)) * 5);
  return `${dim(who)} ${paint("━".repeat(n), COLORS[who])}${dim("─".repeat(5 - n))}`;
};

/** Left and right on one line. When both don't fit, only the one that matters more: never a wrapped line. */
const spread = (left: string, right: string, cols: number, keep: "left" | "right" = "left") => {
  if (width(left) + width(right) + 1 > cols) return keep === "right" && right ? right : left;
  return `${left}${" ".repeat(cols - width(left) - width(right))}${right}`;
};

/** Plain text cut to a width with an ellipsis. */
const cut = (text: string, w: number) => ([...text].length <= w ? text : `${[...text].slice(0, w - 1).join("").trimEnd()}…`);

/** The text starts after the widest label, " TA UPP " plus a space. */
const CARD_INDENT = 9;

/** One card: the newest on a block of its colour in bold, with what to say under it; older ones quieter, the
 * headline only, on one line each. When it was made on the right. */
function renderCard(c: Card, newest: boolean, why: boolean, now: number, inner: number): string[] {
  const color = CARD_COLORS[c.kind];
  const label = newest ? chip(LABEL[c.kind], color) : ` ${paint(LABEL[c.kind], color)} `;
  const age = now - c.at < 30 ? "nu" : clock(c.at);
  const textWidth = Math.max(10, inner - CARD_INDENT - age.length - 1);
  const rows = (newest ? wrap(c.text, textWidth) : [cut(c.text, textWidth)]).map((t, i) => {
    const text = newest ? bold(t) : dim(t);
    const left = `${i ? " ".repeat(CARD_INDENT) : `${label}${" ".repeat(CARD_INDENT - width(label))}`}${text}`;
    return i ? left : spread(left, dim(age), inner);
  });
  const under = (text: string, style: (s: string) => string) =>
    rows.push(...wrap(text, inner - CARD_INDENT).map((t) => `${" ".repeat(CARD_INDENT)}${style(t)}`));
  if (newest && c.detail) under(c.detail, (t) => t);
  if (why && c.why) under(`↳ ${c.why}`, dim);
  return rows;
}

export function renderLive(s: LiveState, cols: number, rows: number): string[] {
  const inner = Math.max(20, cols - 2);
  const pad = (l: string) => ` ${l}`;
  const rule = pad(dim("─".repeat(inner)));

  const header = pad(spread(`${paint("●", COLORS.rec)} ${bold("REC")} ${clock(s.elapsed)}`, `${meter(s.levels.Du, "Du")}  ${meter(s.levels.Kund, "Kund")}`, inner));
  // The keys that fit, most needed first, shown in their usual order.
  const agendaKey = s.agenda ? [[s.agenda.list ? "1–9 bocka av · a tillbaka" : "a agenda", s.agenda.list ? 0 : 2]] : [];
  const all = s.cards
    ? [["m markera", 1], ["x göm", 3], ["d varför", 4], ...agendaKey, ...(s.protoKey === false ? [] : [["p prototyp", 2]]), ["q avsluta", 0]]
    : [["m markera", 1], ...agendaKey, ["q avsluta", 0]];
  const byNeed = [...all].sort((a, b) => (a[1] as number) - (b[1] as number));
  const keep = new Set<string>();
  for (const [k] of byNeed) {
    const next = all.filter(([x]) => keep.has(x as string) || x === k).map(([x]) => x).join(" · ");
    if (next.length <= inner) keep.add(k as string);
  }
  const keysHelp = all.filter(([k]) => keep.has(k as string)).map(([k]) => k).join(" · ");
  const hint = s.input ? "↵ bygg · esc avbryt" : "↵ det ni pratar om nu · esc avbryt";
  const typed = s.input == null ? "" : [...s.input].slice(-Math.max(5, inner - 16 - hint.length)).join("");
  const footer =
    s.input != null
      ? pad(`${paint("Prototyp av:", COLORS.ok)} ${typed}${paint("▏", COLORS.ok)}  ${dim(hint)}`)
      : pad(spread(dim(keysHelp), s.notice ? paint(s.notice, COLORS.warn) : "", inner, "right"));
  const problems = s.problems.flatMap((p) => wrap(p, inner - 2).map((l, i) => pad(paint(`${i ? " " : "!"} ${l}`, COLORS.warn))));

  const protoRows = s.proto ? renderProto(s.proto, inner).map(pad) : [];
  const agendaRows = s.agenda
    ? s.agenda.list
      ? [...renderAgendaList(s.agenda.agenda, inner).map(pad), rule]
      : [pad(styleAgendaLine(cut(agendaLine(s.agenda.agenda), inner)))]
    : [];
  const cards = s.agenda?.list
    ? [...protoRows, ...agendaRows]
    : !s.cards
    ? protoRows.length
      ? [...protoRows, rule]
      : []
    : [
        ...protoRows,
        ...(s.cards.shown.length
          ? s.cards.shown.flatMap((c, i) => renderCard(c, i === 0, i === 0 && s.cards?.why === true, s.elapsed, inner))
          : [dim("Korten dyker upp här.")]
        ).map(pad),
        rule,
      ];

  // The conversation: a speaker's name once per turn, the text wrapped beside it.
  const textWidth = inner - 6;
  const body: string[] = [];
  for (const l of merge(s.lines)) {
    wrap(l.text, textWidth).forEach((t, i) => {
      const label = i ? "      " : `${paint(l.who.padEnd(4), COLORS[l.who])}  `;
      body.push(pad(`${label}${t}`));
    });
  }
  if (s.waiting > 0) body.push(pad(`      ${dim("…")}`));
  if (!body.length) body.push(pad(dim("Lyssnar. Texten kommer här när någon pratar.")));

  const top = s.agenda && !s.agenda.list ? [...agendaRows, ...cards] : cards;
  const room = Math.max(1, rows - 4 - top.length - problems.length);
  const shown = body.slice(-room);
  const filler = Array.from({ length: room - shown.length }, () => "");
  return [header, rule, ...top, ...shown, ...filler, ...problems, rule, footer];
}
