// The meeting's agenda: what the user wants to tell, show, ask and get decided, prepared anywhere and followed in
// the call. Any Claude (this chat, the desktop app) writes it as a markdown file into ~/Viska/inkorg/; Viska
// picks up the one for today's meeting with that contact, adds what the user notes in the prep chat, and during the
// call the cards tick items off and nudge when the talk touches an open one. Afterwards it lies in the meeting's
// folder with what was covered, and the follow-up says what wasn't.
//
//   # Agenda: Exempel El
//   Kontakt: exempel-el            (the contact's file name or name; Område: kunder when it's ambiguous)
//   Datum: 2026-12-19              (the day of the meeting; without it the file counts for three days)
//   Längd: 30 min                  (optional: when the calendar doesn't say)
//   Mål: Ett ja till pilotstart i januari.
//
//   ## Ta upp
//   - ! Hur offertflödet blir steg för steg        (! or "(måste)": a must)
//   ## Visa
//   - Offertutkastet i Outlook
//   ## Fråga
//   - Vem godkänner offerter i dag?
//   ## Beslut
//   - ! Pilotstart 15 januari?
//   ## Underlag
//   - Presentationen: tre steg, ingen ny app.     (anything else is notes for the cards)

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Area } from "../areas.js";
import type { Client } from "../cards/context.js";

export type AgendaKind = "ta upp" | "visa" | "fråga" | "beslut";
export const AGENDA_KINDS: AgendaKind[] = ["ta upp", "visa", "fråga", "beslut"];
export const AGENDA_LABEL: Record<AgendaKind, string> = { "ta upp": "Ta upp", visa: "Visa", fråga: "Fråga", beslut: "Beslut" };

export type AgendaItem = {
  /** a1, a2…: how the cards refer to it. */
  id: string;
  kind: AgendaKind;
  text: string;
  must: boolean;
  done: boolean;
  /** Seconds into the meeting when it was covered. */
  doneAt?: number;
};

export type Agenda = {
  /** The file it came from, when it came from the inbox. */
  file: string | null;
  title: string;
  area: string | null;
  contact: string | null;
  date: string | null;
  minutes: number | null;
  goal: string | null;
  /** Everything that isn't an item or a field: background for the cards. */
  notes: string;
  items: AgendaItem[];
};

/** At most this many items: an agenda, not a script. */
export const MAX_ITEMS = 20;

/** The inbox other Claude sessions write to: one folder, so nothing else of Viska's has to be shared. */
export const inboxDir = (root: string) => join(root, "inkorg");

/** A heading as a kind of item, or null for notes. */
export function kindOfHeading(h: string): AgendaKind | null {
  const s = h.toLowerCase().replace(/[^\p{L} ]/gu, "").trim();
  if (/^(ta upp|berätta|säga|säg|presentera|tell|present|bring up|talk)/.test(s)) return "ta upp";
  if (/^(visa|demo|demonstrera|show)/.test(s)) return "visa";
  if (/^(fråg|ask|question)/.test(s)) return "fråga";
  if (/^(beslut|besluta|decision|decide)/.test(s)) return "beslut";
  return null;
}

const FIELD = /^(kontakt|kund|område|datum|längd|tid|mål|syfte)\s*:\s*(.+)$/i;
const MUST = /^(\[!\]|!|⚠️?|\*\*måste\*\*:?|måste:)\s*/i;
const MUST_END = /\s*\((måste|viktigt|must)\)\s*$/i;

/** An agenda from markdown. Lenient: whatever Claude or the user wrote, as long as items are list lines under a
 * heading that names a kind. */
export function parseAgenda(md: string, file: string | null = null): Agenda {
  const a: Agenda = { file, title: "Agenda", area: null, contact: null, date: null, minutes: null, goal: null, notes: "", items: [] };
  const notes: string[] = [];
  let kind: AgendaKind | null = null;
  let inSection = false;
  for (const raw of md.replace(/\r/g, "").split("\n")) {
    const line = raw.trim();
    const h1 = line.match(/^#\s+(.+)$/);
    if (h1 && a.title === "Agenda") {
      a.title = (h1[1] ?? "").replace(/^(agenda|dagordning)\s*[:–-]\s*/i, "").trim() || "Agenda";
      continue;
    }
    const h = line.match(/^#{2,6}\s+(.+)$/);
    if (h) {
      kind = kindOfHeading(h[1] ?? "");
      inSection = true;
      if (!kind) notes.push(line);
      continue;
    }
    const field = !inSection || !kind ? line.match(FIELD) : null;
    if (field) {
      const key = (field[1] ?? "").toLowerCase();
      const value = (field[2] ?? "").trim();
      if (key === "kontakt" || key === "kund") a.contact = value;
      else if (key === "område") a.area = value.toLowerCase();
      else if (key === "datum") a.date = value.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? null;
      else if (key === "längd" || key === "tid") a.minutes = Number(value.match(/\d+/)?.[0]) || null;
      else a.goal = value;
      continue;
    }
    const item = line.match(/^(?:[-*•]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/);
    if (kind && item && a.items.length < MAX_ITEMS) {
      let text = (item[1] ?? "").trim();
      const must = MUST.test(text) || MUST_END.test(text);
      text = text.replace(MUST, "").replace(MUST_END, "").replace(/\*\*/g, "").trim();
      if (text) a.items.push({ id: `a${a.items.length + 1}`, kind, text, must, done: false });
      continue;
    }
    if (line) notes.push(raw.trimEnd());
  }
  a.notes = notes.join("\n").trim();
  return a;
}

const today = (d: Date) => d.toLocaleDateString("sv-SE");
const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Whether an agenda's Kontakt line means this contact: the file name, or its name. */
export function isFor(a: Pick<Agenda, "contact">, client: Client | null): boolean {
  if (!a.contact) return client === null;
  if (!client) return false;
  const want = norm(a.contact);
  return want === norm(client.slug) || want === norm(client.name) || (want.length > 3 && norm(client.name).startsWith(want));
}

/** Today's agenda for this meeting from the inbox: the right area (or none named), the right contact, dated today
 * (or undated and at most three days old). One that names this area beats one that names none; then the newest.
 * Never another contact's or another area's. */
export function findAgenda(dir: string, area: Area, client: Client | null, now = new Date()): Agenda | null {
  if (!existsSync(dir)) return null;
  const found = readdirSync(dir)
    .filter((n) => n.endsWith(".md") && !n.startsWith("."))
    .flatMap((n) => {
      const path = join(dir, n);
      try {
        const st = statSync(path);
        if (!st.isFile()) return [];
        const a = parseAgenda(readFileSync(path, "utf8"), path);
        if (a.area && a.area !== area.id) return [];
        if (!isFor(a, client)) return [];
        if (a.date ? a.date !== today(now) : now.getTime() - st.mtimeMs > 3 * 86_400_000) return [];
        return a.items.length ? [{ a, at: st.mtimeMs, named: a.area === area.id }] : [];
      } catch {
        return [];
      }
    })
    .sort((x, y) => Number(y.named) - Number(x.named) || y.at - x.at);
  return found[0]?.a ?? null;
}

/** An empty agenda, for when the prep chat notes the first item. */
export const emptyAgenda = (title: string): Agenda => ({
  file: null,
  title,
  area: null,
  contact: null,
  date: null,
  minutes: null,
  goal: null,
  notes: "",
  items: [],
});

/** Adds an item (from the prep chat); a repeat of an existing one is skipped. */
export function addItem(a: Agenda, kind: AgendaKind, text: string, must = false): Agenda {
  const t = text.trim().replace(/[.]$/, "");
  if (!t || a.items.length >= MAX_ITEMS || a.items.some((i) => norm(i.text) === norm(t))) return a;
  return { ...a, items: [...a.items, { id: `a${a.items.length + 1}`, kind, text: t, must, done: false }] };
}

/** What the prep chat confirmed, as items: its lines "Noterat (fråga): …". */
export function notesFromChat(answers: string[]): { kind: AgendaKind; text: string }[] {
  return answers.flatMap((a) =>
    [...a.matchAll(/^\s*(?:[-*•]\s*)?Noterat\s*\(\s*(ta upp|visa|fråga|beslut)\s*\)\s*:\s*(.+)$/gim)].map((m) => ({
      kind: (m[1] ?? "").toLowerCase() as AgendaKind,
      text: (m[2] ?? "").trim(),
    })),
  );
}

export const openItems = (a: Agenda) => a.items.filter((i) => !i.done);

/** The next thing to get to: the first open must, else the first open item. */
export const nextOpen = (a: Agenda): AgendaItem | null => openItems(a).find((i) => i.must) ?? openItems(a)[0] ?? null;

/** Marks items as covered; unknown ids are ignored. Returns the ids that changed. */
export function markDone(a: Agenda, ids: string[], at: number): string[] {
  const changed: string[] = [];
  for (const i of a.items)
    if (ids.includes(i.id) && !i.done) {
      i.done = true;
      i.doneAt = at;
      changed.push(i.id);
    }
  return changed;
}

/** The agenda for Claude: the goal, one line per item with its id, then the notes. */
export function agendaPrompt(a: Agenda | null): string {
  if (!a || !a.items.length) return "Ingen agenda.";
  const items = a.items.map((i) => `- ${i.id} [${i.kind}${i.must ? ", måste" : ""}${i.done ? ", avklarad" : ""}] ${i.text}`);
  return [a.goal ? `Mål: ${a.goal}` : null, ...items, a.notes ? `\nAnteckningar:\n${a.notes}` : null].filter((l) => l !== null).join("\n");
}

/** The agenda as markdown with what was covered: for the meeting's folder and the follow-up. */
export function agendaMarkdown(a: Agenda, clock: (s: number) => string = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`): string {
  const lines = [`# Agenda: ${a.title}`, ...(a.goal ? ["", `Mål: ${a.goal}`] : [])];
  for (const kind of AGENDA_KINDS) {
    const items = a.items.filter((i) => i.kind === kind);
    if (!items.length) continue;
    lines.push("", `## ${AGENDA_LABEL[kind]}`);
    for (const i of items) lines.push(`- ${i.done ? `✓ ${i.text} (${clock(i.doneAt ?? 0)})` : `○ ${i.text}`}${i.must ? " (måste)" : ""}`);
  }
  if (a.notes) lines.push("", a.notes);
  return `${lines.join("\n")}\n`;
}

/** The live view's line: "Agenda 2/6 · nästa: Beslut: Pilotstart 15 januari?" */
export function agendaLine(a: Agenda): string {
  const done = a.items.filter((i) => i.done).length;
  const next = nextOpen(a);
  return `Agenda ${done}/${a.items.length}${next ? ` · nästa: ${AGENDA_LABEL[next.kind]}: ${next.text}` : " · allt avklarat"}`;
}
