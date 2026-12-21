// `viska importera <fil> --kund <namn> --datum <åååå-mm-dd> [--tid <hh:mm>] [--titel <text>] [--område <id>]`: a
// transcript from before Viska (tldv, Teams, notes) becomes a meeting with that contact, in the contact's area,
// so the cards and the brief know it too.
// Only the text comes in; the meeting has no audio, so it is never re-transcribed.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import type { Area } from "../areas.js";
import { findContact } from "../cards/context.js";
import { areasOf, loadConfig } from "../config.js";
import type { MeetingInfo } from "../meeting/session.js";
import { COLORS, dim, paint, tilde } from "../ui/term.js";

export type ImportOptions = { file?: string; client?: string; date?: string; time?: string; title?: string; area?: string };

const fail = (text: string) => {
  process.stderr.write(`${text}\n`);
  return 1;
};

export function importMeeting(o: ImportOptions, areas: Area[] = areasOf(loadConfig())): number {
  const usage = "Så här: viska importera <fil> --kund <namn> --datum 2026-12-11 [--tid 14:00] [--titel Effektivitetsanalys] [--område <id>]";
  if (!o.file || !o.client || !o.date) return fail(usage);
  const file = resolve(o.file);
  if (!existsSync(file)) return fail(`Hittar inte ${o.file}.`);
  if (![".txt", ".md", ".vtt", ".srt"].includes(extname(file).toLowerCase())) return fail("Bara text: .txt, .md, .vtt eller .srt.");
  const hit = findContact(areas, o.client, o.area);
  if ("error" in hit) return fail(hit.error);
  const { area, client } = hit.found;
  const meetingsDir = area.meetings;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(o.date) || Number.isNaN(Date.parse(o.date))) return fail("Datum som 2026-12-11.");
  const time = (o.time ?? "12:00").replace(":", "");
  if (!/^([01]\d|2[0-3])[0-5]\d$/.test(time)) return fail("Tid som 14:00.");

  const stamp = `${o.date} ${time}`;
  const dir = join(meetingsDir, stamp);
  if (existsSync(dir)) return fail(`Det finns redan ett möte ${stamp}: välj en annan --tid.`);
  const text = readFileSync(file, "utf8").trim();
  if (!text) return fail("Filen är tom.");

  const title = `${o.title ?? "Möte"} ${o.date}: ${client.name}`;
  const info: MeetingInfo = {
    title,
    length: 0,
    marks: [],
    area: area.id,
    client: client.name,
    clientSlug: client.slug,
    imported: basename(file),
  };
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "möte.json"), `${JSON.stringify(info, null, 2)}\n`);
  writeFileSync(join(dir, "transkript.md"), `# ${title}\n\nImporterat från ${basename(file)}.  \nMed: ${client.name}\n\n${text}\n`);
  process.stdout.write(`  ${paint("✓", COLORS.ok)} ${title} ${dim(`→ ${tilde(dir)}`)}\n`);
  process.stdout.write(`  ${dim(`viska förbered ${client.slug} sammanfattar det och skriver en inför-brief.`)}\n`);
  return 0;
}
