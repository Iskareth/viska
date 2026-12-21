// What the cards know, and nothing else, so nothing from another contact or another area comes up in a call:
//   the area                         what the business does, or the user himself, or the employer (areas.ts)
//   the contact in this call         one file from the area's kontakter/, chosen when the meeting starts
//   what the user wants from the call    his own words at the start (the focus)
//   before this meeting              the latest brief from viska förbered, if no meeting has come since
//   earlier meetings with them       their summaries, or their transcripts within a budget (history.ts)
// Contact files and meetings live on the user's Mac, never in the repo.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Area, areaBackground, KINDS } from "../areas.js";
import { repoFile } from "../repo.js";
import { personalise, user } from "../user.js";

export { repoFile };

/** A contact: a client, a company the user applied to, a colleague or a team. Known by its domains and addresses. */
export type Client = { slug: string; name: string; path: string; domains: string[]; emails: string[] };

/** "Domäner: a.se, b.se" and "E-post: x@y.se" lines in a contact file. */
const listed = (text: string, label: string) =>
  [...text.matchAll(new RegExp(`^${label}:\\s*(.+)$`, "gim"))].flatMap((m) =>
    (m[1] ?? "")
      .split(/[,;\s]+/)
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean),
  );

/** The contact files, by name (their first # heading, or the file name). */
export function listClients(dir: string): Client[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md") && !f.startsWith("."))
    .sort()
    .map((f) => {
      const path = join(dir, f);
      const text = readFileSync(path, "utf8");
      const heading = text.match(/^#\s+(.+)$/m)?.[1]?.trim();
      return {
        slug: f.replace(/\.md$/, ""),
        name: heading ?? f.replace(/\.md$/, ""),
        path,
        domains: listed(text, "Domäner"),
        emails: listed(text, "E-post"),
      };
    });
}

/** A contact by --kund: the file name or the start of the name, any case. */
export function pickClient(clients: Client[], wanted: string): Client | null {
  const w = wanted.toLowerCase();
  return (
    clients.find((c) => c.slug.toLowerCase() === w) ??
    clients.find((c) => c.name.toLowerCase().startsWith(w) || c.slug.toLowerCase().startsWith(w)) ??
    null
  );
}

/** A template from context/ with {{name}} filled in. A function as replacement, so a $ in the text stays. */
export function fill(name: string, values: Record<string, string>): string {
  return personalise(Object.entries(values).reduce((t, [k, v]) => t.replaceAll(`{{${k}}}`, () => v), readFileSync(repoFile(name), "utf8")));
}

export type CardContext = {
  area: Area;
  areas: Area[];
  client: Client | null;
  /** "intern" or "extern", when known. */
  meetingKind: string | null;
  /** What the user said he wants from the call. */
  focus: string | null;
  /** The brief from viska förbered, when it still applies. */
  brief: string | null;
  /** The user's agenda for this meeting, as agendaPrompt() writes it. */
  agenda?: string | null;
  /** Earlier meetings with this contact, as text (history.ts). */
  history: string | null;
};

/** Viska's system prompt for this meeting, written into the meeting's folder; returns its path. */
export function writePrompt(meetingDir: string, ctx: CardContext): string {
  const rules = KINDS[ctx.area.kind];
  const who = ctx.client
    ? `${ctx.meetingKind ? `An ${ctx.meetingKind === "intern" ? "internal" : "external"} meeting. ` : ""}${readFileSync(ctx.client.path, "utf8").trim()}`
    : "Ingen kontaktfil vald. Anta ingenting om dem: fråga hellre.";
  const prompt = fill("kort.md", {
    roll: rules.role,
    kortguide: rules.cards,
    bakgrund: areaBackground(ctx.area, ctx.areas),
    kontakt: who,
    fokus: ctx.focus || "Inget sagt.",
    inför: ctx.brief ?? "Ingen förberedelse inför det här mötet.",
    agenda: ctx.agenda ?? "Ingen agenda.",
    historik: ctx.client ? (ctx.history ?? "Inga tidigare möten sparade.") : "Ingen kontakt vald.",
  });
  const path = join(meetingDir, "kort-underlag.md");
  writeFileSync(path, prompt);
  return path;
}

/** The first message of a meeting. */
export const intro = (client: Client | null, date: Date, focus?: string | null) =>
  `Mötet börjar nu, ${date.toLocaleDateString("sv-SE")}. ${client ? `Med: ${client.name}.` : "Ingen kontakt vald."} ` +
  `${focus ? `${user().förnamn} vill: ${focus} ` : ""}Inga kort än: svara {"cards":[]}.`;

export type Found = { area: Area; client: Client };

/**
 * A contact by --kund, looked up in one area (--område) or across all of them. Must be unambiguous: the same
 * name in two areas is an error that names both, so nothing gets mixed up between areas.
 */
export function findContact(areas: Area[], wanted: string, areaId?: string): { found: Found } | { error: string } {
  const pool = areaId ? areas.filter((a) => a.id === areaId) : areas;
  if (areaId && !pool.length) return { error: `Det finns inget område "${areaId}". Områden: ${areas.map((a) => a.id).join(", ")}.` };
  const hits = pool.flatMap((area) => {
    const c = pickClient(listClients(area.contacts), wanted);
    return c ? [{ area, client: c }] : [];
  });
  if (hits.length === 1) return { found: hits[0] as Found };
  if (!hits.length) return { error: `Hittar ingen kontakt "${wanted}"${areaId ? ` i ${areaId}` : ""}.` };
  return { error: `"${wanted}" finns i flera områden (${hits.map((h) => h.area.id).join(", ")}): ange --område.` };
}

/**
 * A new contact file in the area, from the start screen: its name, and the domain or address that will
 * recognise it in the calendar next time. Never overwrites: a taken name gets -2, -3.
 */
export function createContact(area: Area, name: string, slug: string, known: { domain?: string | null; email?: string | null }): Client {
  mkdirSync(area.contacts, { recursive: true });
  let s = slug || "kontakt";
  for (let n = 2; existsSync(join(area.contacts, `${s}.md`)); n++) s = `${slug}-${n}`;
  const path = join(area.contacts, `${s}.md`);
  const lines = [
    `# ${name}`,
    "",
    ...(known.domain ? [`Domäner: ${known.domain}`] : []),
    ...(known.email && !known.domain ? [`E-post: ${known.email}`] : []),
    "",
    "Skriv här vad korten ska veta: vad de gör, vem du pratar med, vad som är oklart.",
    "",
  ];
  writeFileSync(path, lines.join("\n"));
  return listClients(area.contacts).find((c) => c.slug === s) as Client;
}
