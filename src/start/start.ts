// The start screen: today's meetings from the linked calendars (the current or next one marked), then one line
// to type or say (tab) what the meeting is and what the user wants from it. Claude (no tools) works out the area, the
// contact, internal or external and the focus; the user corrects with a key; then Viska preps (the brief, then a chat:
// src/prep/chat.ts) and records.
//
//   I dag
//   ▸ 10:30–11:15  Intervju                         Privat · extern · Acme
//     13:00–13:30  Mittbolag × Exempel El          Kunder · extern · Exempel El
//   Berätta om mötet, eller ↵ för Mittbolag × Exempel El:
//   tab prata in · esc avsluta
//   › Mötet med Exempel nu om bilavgiften, se till att jag har koll på vad vi lovade
//
//   Kunder · extern · Exempel El
//   Fokus: bilavgiften och vad vi lovade
//   ↵ förbered och spela in · s spela in direkt
//   o område · k kontakt · i intern/extern · q avsluta
//
// Förbered is the brief (with a contact), then the prep chat; an empty ↵ there records. It needs something to work
// from: a contact, or what the user said. ↵ without saying anything: the marked meeting, or straight to the keys in
// the first area, no contact (so ↵ ↵ records at once). --kund and --område skip the screen; viska spela-in skips it and the prep.

import type { Area } from "../areas.js";
import { type Classified, current, slugOf } from "../calendar/classify.js";
import { type Client, createContact, findContact, listClients } from "../cards/context.js";
import { todaysMeetings } from "../commands/calendar.js";
import { areasOf, type Config } from "../config.js";
import { bold, COLORS, dim, paint, soft, width, waitKey } from "../ui/term.js";
import type { Dictator } from "./dictate.js";
import { readLine } from "./input.js";
import { askIntent, type Intent } from "./intent.js";

const say = (line = "") => process.stdout.write(`  ${line}\n`);

export type Start = {
  area: Area;
  areas: Area[];
  client: Client | null;
  meetingKind: "intern" | "extern" | null;
  focus: string | null;
  /** The calendar event's title, when the meeting is one. */
  event: string | null;
  /** When the calendar event ends: the agenda's warning comes before it. */
  ends?: Date | null;
  /** Prep (summaries and a brief) before recording. */
  prepare: boolean;
};

const hhmm = (d: Date) => d.toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" });

/** "Kunder · extern · Exempel El" */
export const describe = (s: Pick<Start, "area" | "meetingKind" | "client">) =>
  [s.area.name, s.meetingKind ?? "intern eller extern?", s.client?.name ?? "ingen kontakt"].join(" · ");

/** The list of today's meetings, one line each, the marked one with ▸. */
export function renderToday(items: Classified[], marked: Classified | null, cols: number): string[] {
  return items.map((m) => {
    const left = `${m === marked ? paint("▸", COLORS.ok) : " "} ${hhmm(m.event.start)}–${hhmm(m.event.end)}  `;
    const right = dim(`${m.area.name} · ${m.meetingKind}${m.client ? ` · ${m.client.name}` : ""}`);
    const room = Math.max(8, cols - 4 - width(left) - width(right) - 2);
    const t = [...m.event.title].length > room ? `${[...m.event.title].slice(0, room - 1).join("")}…` : m.event.title;
    return `${left}${t}${" ".repeat(Math.max(2, cols - 4 - width(left) - width(t) - width(right)))}${right}`;
  });
}

type Suggestion = Classified["suggestion"];
type Draft = Start & { suggestion: Suggestion };

/** A start from a calendar meeting. */
const fromEvent = (m: Classified, areas: Area[]): Draft => ({
  area: m.area,
  areas,
  client: m.client,
  meetingKind: m.meetingKind,
  focus: null,
  event: m.event.title,
  ends: m.event.end,
  prepare: true,
  suggestion: m.client ? null : m.suggestion,
});

/** A start from what Claude made of the user's words. */
export function fromIntent(i: Intent, areas: Area[], today: Classified[]): Draft {
  const area = areas.find((a) => a.id === i.area) as Area;
  const ev = i.event ? today.find((m) => m.event.id === i.event) : undefined;
  const client = i.contact ? (listClients(area.contacts).find((c) => c.slug === i.contact) ?? null) : (ev?.area.id === area.id ? ev.client : null);
  return {
    area,
    areas,
    client,
    meetingKind: i.meetingKind ?? ev?.meetingKind ?? null,
    focus: i.focus,
    event: ev?.event.title ?? null,
    ends: ev?.event.end ?? null,
    prepare: i.prepare,
    suggestion: client
      ? null
      : i.newContact
        ? { name: i.newContact, slug: slugOf(i.newContact), domain: ev?.suggestion?.domain ?? null, email: ev?.suggestion?.email ?? "" }
        : (ev?.suggestion ?? null),
  };
}

/** Choose from a numbered list; null for none, undefined for quit. */
async function pick<T>(title: string, items: T[], label: (t: T) => string, none: string): Promise<T | null | undefined> {
  say(soft(title));
  const listed = items.slice(0, 9);
  listed.forEach((t, i) => say(`${paint(String(i + 1), COLORS.ok)}  ${label(t)}`));
  say(`${paint("↵", COLORS.ok)}  ${dim(none)}`);
  const key = await waitKey([...listed.map((_, i) => String(i + 1)), "enter", "q"]);
  if (key === "q" || key === "ctrl-c") return undefined;
  return key === "enter" ? null : (listed[Number(key) - 1] ?? null);
}

/** Choose a contact in the area by number, n for a new one, ↵ for none; undefined for quit. */
async function chooseContact(area: Area, dictation: Dictator | null = null): Promise<Client | null | undefined> {
  const listed = listClients(area.contacts).slice(0, 9);
  say(soft(`Vem är mötet med? (${area.name})`));
  listed.forEach((c, i) => say(`${paint(String(i + 1), COLORS.ok)}  ${c.name}`));
  say(`${paint("n", COLORS.ok)}  ${dim("ny kontakt")}   ${paint("↵", COLORS.ok)}  ${dim("ingen")}`);
  const key = await waitKey([...listed.map((_, i) => String(i + 1)), "n", "enter", "q"]);
  if (key === "q" || key === "ctrl-c") return undefined;
  if (key === "enter") return null;
  if (key === "n") {
    const name = await readLine(`  ${dim("Namn:")} `, { dictation });
    if (!name) return null;
    const domain = await readLine(`  ${dim("Domän eller e-post (valfritt):")} `);
    const d = domain && !domain.includes("@") ? domain.toLowerCase() : null;
    const e = domain?.includes("@") ? domain.toLowerCase() : null;
    return createContact(area, name, slugOf(name), { domain: d, email: e });
  }
  return listed[Number(key) - 1] ?? null;
}

/** The manual way: area, then contact. */
async function manual(areas: Area[], focus: string | null, dictation: Dictator | null): Promise<Draft | undefined> {
  const first = areas[0] as Area;
  const area = areas.length === 1 ? first : await pick("Vilket område?", areas, (a) => a.name, first.name);
  if (area === undefined) return undefined;
  const a = area ?? first;
  const client = await chooseContact(a, dictation);
  if (client === undefined) return undefined;
  return { area: a, areas, client, meetingKind: null, focus, event: null, prepare: !!client, suggestion: null };
}

export type StartOptions = {
  client?: string;
  area?: string;
  claudeBin: string | null;
  direct?: boolean;
  /** Talking instead of typing on the text lines (tab), when it works here. */
  dictation?: Dictator | null;
};

/** Something to prep from: a contact, or what the user said he wants. Needs Claude. */
export const canPrepare = (s: Pick<Start, "client" | "focus">, claudeBin: string | null) => !!(claudeBin && (s.client || s.focus));

/** Recording at once: the given area (or the first), no contact, no prep. */
const quick = (areas: Area[], area: Area): Draft => ({
  area,
  areas,
  client: null,
  meetingKind: null,
  focus: null,
  event: null,
  prepare: false,
  suggestion: null,
});

export async function chooseStart(config: Config, opts: StartOptions): Promise<Start | undefined> {
  const areas = areasOf(config);

  // --kund (and --område): straight to that contact.
  if (opts.client) {
    const hit = findContact(areas, opts.client, opts.area);
    if ("error" in hit) {
      say(paint(`✗ ${hit.error}`, COLORS.warn));
      return undefined;
    }
    const s: Start = { area: hit.found.area, areas, client: hit.found.client, meetingKind: null, focus: null, event: null, prepare: false };
    say(`${paint("✓", COLORS.ok)} ${describe(s)}`);
    return s;
  }
  if (opts.area) {
    const area = areas.find((a) => a.id === opts.area);
    if (!area) {
      say(paint(`✗ Det finns inget område "${opts.area}". Områden: ${areas.map((a) => a.id).join(", ")}.`, COLORS.warn));
      return undefined;
    }
    if (opts.direct) {
      const { suggestion: _, ...s } = quick(areas, area);
      say(`${paint("✓", COLORS.ok)} ${describe(s)}`);
      return s;
    }
    const client = await chooseContact(area, opts.dictation ?? null);
    if (client === undefined) return undefined;
    return { area, areas, client, meetingKind: null, focus: null, event: null, prepare: !!client };
  }

  // viska spela-in: straight to recording, in the first area.
  if (opts.direct) {
    const { suggestion: _, ...s } = quick(areas, areas[0] as Area);
    say(`${paint("✓", COLORS.ok)} ${describe(s)}`);
    return s;
  }

  // Today's meetings, then what the user says.
  const { meetings, problems } = await todaysMeetings(config);
  const cols = process.stdout.columns || 80;
  const marked = current(meetings);
  if (meetings.length) {
    say(soft("I dag"));
    for (const line of renderToday(meetings, marked, cols)) say(line);
    say();
  }
  for (const p of problems) say(dim(`Kalendern: ${p}`));

  let start: Draft | undefined;
  const dictation = opts.dictation ?? null;
  if (opts.claudeBin) {
    // Two short lines, so nothing wraps in a narrow terminal.
    say(soft(marked ? `Berätta om mötet, eller ↵ för ${marked.event.title}:` : "Berätta om mötet: vem, och vad du vill få ut av det."));
    const talk = dictation && !dictation.missing() ? "tab prata in · " : "";
    say(dim(`${talk}${marked ? "" : "↵ spela in direkt · "}esc avsluta`));
    const text = await readLine(`  ${paint("›", COLORS.ok)} `, { dictation });
    if (text === null) return undefined;
    if (!text) {
      start = marked ? fromEvent(marked, areas) : quick(areas, areas[0] as Area);
    } else {
      process.stdout.write(`  ${dim("Viska tolkar…")}`);
      let intent: Intent | null = null;
      try {
        intent = await askIntent(opts.claudeBin, text, areas, meetings, config.root);
      } catch {}
      process.stdout.write("\r\x1b[K");
      start = intent ? fromIntent(intent, areas, meetings) : await manual(areas, text, dictation);
      if (!intent) say(dim("Kunde inte tolka det: välj själv, det du sa blir fokus."));
    }
  } else if (marked) {
    start = fromEvent(marked, areas);
  } else {
    start = quick(areas, areas[0] as Area);
  }
  if (!start) return undefined;

  // Show what Viska made of it; correct with a key.
  for (;;) {
    say();
    say(bold(describe(start)));
    if (start.focus) say(`${dim("Fokus:")} ${start.focus}`);
    const suggestion = !start.client ? start.suggestion : null;
    if (suggestion) say(`${dim("Ny kontakt?")} ${suggestion.name}${suggestion.domain ? dim(` (${suggestion.domain})`) : ""} ${dim("n skapar den")}`);
    const canPrep = canPrepare(start, opts.claudeBin);
    // Two short lines, so the keys never wrap in a narrow terminal.
    say(dim(`${canPrep ? "↵ förbered och spela in · s spela in direkt" : "↵ spela in"}${suggestion ? " · n ny kontakt" : ""}`));
    say(dim("o område · k kontakt · i intern/extern · q avsluta"));
    const key = await waitKey(["enter", "s", "o", "k", "i", "q", ...(suggestion ? ["n"] : [])]);
    if (key === "q" || key === "ctrl-c") return undefined;
    if (key === "enter" || key === "s") {
      const { suggestion: _, ...done } = start;
      return { ...done, prepare: key === "enter" && canPrep };
    }
    if (key === "o") {
      const i = areas.findIndex((a) => a.id === start?.area.id);
      const next = areas[(i + 1) % areas.length] as Area;
      const name: string | null = start.client?.name ?? start.suggestion?.name ?? null;
      start = { ...start, area: next, client: null, suggestion: name ? { name, slug: slugOf(name), domain: start.suggestion?.domain ?? null, email: start.suggestion?.email ?? "" } : null };
    }
    if (key === "k") {
      const c = await chooseContact(start.area, dictation);
      if (c === undefined) return undefined;
      start = { ...start, client: c };
    }
    if (key === "i") start = { ...start, meetingKind: start.meetingKind === "extern" ? "intern" : "extern" };
    if (key === "n" && suggestion) {
      const client = createContact(start.area, suggestion.name, suggestion.slug, { domain: suggestion.domain, email: suggestion.email || null });
      say(`${paint("✓", COLORS.ok)} Ny kontakt: ${client.path}`);
      start = { ...start, client, suggestion: null };
    }
  }
}
