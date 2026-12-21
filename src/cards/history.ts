// A client's history on this Mac: every earlier meeting with them (recorded by Viska or imported), and the
// latest brief written before a meeting (viska förbered). Only meetings tagged with this client count: a
// meeting with someone else, or with no client chosen, never comes along.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { MeetingInfo } from "../meeting/session.js";
import type { Client } from "./context.js";

export type PastMeeting = {
  dir: string;
  /** The folder's name: "2026-12-16 1400". */
  stamp: string;
  title: string;
  length: number;
  imported: boolean;
  /** sammanfattning.md, when there is one. */
  summary: string | null;
  /** transkript.md. */
  transcript: string | null;
};

const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8").trim() : null);
const MEETING_FOLDER = /^\d{4}-\d{2}-\d{2} \d{4}(-\d+)?$/;

/** True when a meeting's möte.json says it was with this client. */
export const isWith = (info: Partial<MeetingInfo>, client: Client) =>
  info.clientSlug ? info.clientSlug === client.slug : !!info.client && info.client === client.name;

/** Every meeting with this client in the meetings folder, newest first, except the one in `skip`. */
export function meetingsWith(meetingsDir: string, client: Client, skip?: string): PastMeeting[] {
  if (!existsSync(meetingsDir)) return [];
  return readdirSync(meetingsDir)
    .filter((n) => MEETING_FOLDER.test(n))
    .sort()
    .reverse()
    .flatMap((stamp) => {
      const dir = join(meetingsDir, stamp);
      if (dir === skip) return [];
      let info: Partial<MeetingInfo>;
      try {
        info = JSON.parse(readFileSync(join(dir, "möte.json"), "utf8"));
      } catch {
        return [];
      }
      if (!isWith(info, client)) return [];
      return [
        {
          dir,
          stamp,
          title: info.title ?? `Möte ${stamp}`,
          length: info.length ?? 0,
          imported: !!info.imported,
          summary: read(join(dir, "sammanfattning.md")),
          transcript: read(join(dir, "transkript.md")),
        },
      ];
    });
}

/** Text cut to a length, keeping the start and more of the end (where the next steps usually are). */
export function cutMiddle(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.4);
  const tail = max - head;
  return `${text.slice(0, head).trimEnd()}\n\n[… ${text.length - max} tecken utelämnade …]\n\n${text.slice(-tail).trimStart()}`;
}

export type History = { text: string; included: PastMeeting[]; left: PastMeeting[] };

/**
 * The meetings as one text for the cards, newest first, within a budget in characters. Summaries come first and
 * go in whole (they are short); the room left goes to the transcripts of meetings without one, cut, the newest
 * getting the most. What doesn't fit is named at the end.
 */
export function historyText(meetings: PastMeeting[], budget = 40_000): History {
  const blocks = new Map<PastMeeting, string>();
  const head = (m: PastMeeting, kind: string) => `## ${m.stamp}: ${m.title}\n${kind}${m.imported ? ", importerat" : ""}:\n\n`;
  let room = budget;
  for (const m of meetings.filter((x) => x.summary)) {
    const block = head(m, "Sammanfattning") + m.summary;
    if (block.length > room) continue;
    blocks.set(m, block);
    room -= block.length;
  }
  let first = true;
  for (const m of meetings.filter((x) => !x.summary && x.transcript)) {
    const h = head(m, "Transkript (ingen sammanfattning än)");
    const fits = Math.min(first ? 20_000 : 6_000, room - h.length);
    first = false;
    if (fits < 1_500) continue;
    const block = h + cutMiddle(m.transcript ?? "", fits);
    blocks.set(m, block);
    room -= block.length;
  }
  const included = meetings.filter((m) => blocks.has(m));
  const left = meetings.filter((m) => !blocks.has(m) && (m.summary || m.transcript));
  const parts = included.map((m) => blocks.get(m) as string);
  if (left.length) parts.push(`(Äldre möten som inte fick plats: ${left.map((m) => m.stamp).join(", ")}.)`);
  return { text: parts.join("\n\n") || "Inga tidigare möten sparade.", included, left };
}

/** The folder with a contact's briefs: ~/Viska/<område>/kontakter/<namn>/. */
export const briefDir = (clientsDir: string, client: Client) => join(clientsDir, client.slug);

/** The newest brief for this client, and when it was written. */
export function latestBrief(clientsDir: string, client: Client): { path: string; stamp: string; text: string } | null {
  const dir = briefDir(clientsDir, client);
  if (!existsSync(dir)) return null;
  const name = readdirSync(dir)
    .filter((n) => /^inför-\d{4}-\d{2}-\d{2} \d{4}\.md$/.test(n))
    .sort()
    .at(-1);
  if (!name) return null;
  const path = join(dir, name);
  return { path, stamp: name.slice("inför-".length, -".md".length), text: readFileSync(path, "utf8").trim() };
}

/** A brief counts only if no meeting with the client has happened since it was written. */
export const briefStillValid = (brief: { stamp: string }, meetings: PastMeeting[]) =>
  !meetings.length || brief.stamp >= (meetings[0]?.stamp ?? "");

const MONTHS = ["jan", "feb", "mar", "apr", "maj", "jun", "jul", "aug", "sep", "okt", "nov", "dec"];
/** "2026-12-16 1400" → "16 dec 14:00"; today's only the time. */
export function whenShort(stamp: string, today = new Date()): string {
  const [date, hhmm = ""] = stamp.split(" ");
  const [y, m, d] = (date ?? "").split("-").map(Number);
  const time = `${hhmm.slice(0, 2)}:${hhmm.slice(2, 4)}`;
  const isToday = y === today.getFullYear() && m === today.getMonth() + 1 && d === today.getDate();
  return isToday ? `i dag ${time}` : `${d} ${MONTHS[(m ?? 1) - 1]}`;
}

/** When a file last changed, as "16 dec". */
export const fileDate = (path: string, today = new Date()) => {
  const t = statSync(path).mtime;
  const p = (n: number) => String(n).padStart(2, "0");
  return whenShort(`${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}${p(t.getMinutes())}`, today);
};
