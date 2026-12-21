// `viska förbered <kontakt> [--område <id>]`, and the prep after the start screen: summaries of earlier meetings
// that lack one, then a brief for today. See src/prep/prep.ts. Everything stays inside the contact's area.

import { type Area, KINDS } from "../areas.js";
import { type Client, findContact } from "../cards/context.js";
import { briefStillValid, fileDate, latestBrief, meetingsWith, whenShort } from "../cards/history.js";
import { areasOf, loadConfig } from "../config.js";
import { inTurns, prepModel, summarize, writeBrief } from "../prep/prep.js";
import { find } from "../tools.js";
import { COLORS, dim, paint, tilde } from "../ui/term.js";

const say = (line = "") => process.stdout.write(`  ${line}\n`);
const secs = (t0: number) => `${Math.round((Date.now() - t0) / 1000)} s`;

/** What the cards will know about the contact, three short lines:
 *   kundfil 16 dec
 *   2 möten, senast 16 dec (1 utan sammanfattning)
 *   inför-brief i dag 22:40 */
export function contextLines(area: Area, client: Client, now = new Date()): string[] {
  const meetings = meetingsWith(area.meetings, client);
  const brief = latestBrief(area.contacts, client);
  const missing = meetings.filter((m) => !m.summary).length;
  const count = `${meetings.length} ${meetings.length === 1 ? "möte" : "möten"}`;
  return [
    `${KINDS[area.kind].contactWord}fil ${fileDate(client.path, now)}`,
    meetings.length
      ? `${count}, senast ${whenShort(meetings[0]?.stamp ?? "", now)}${missing ? ` (${missing} utan sammanfattning)` : ""}`
      : "inga tidigare möten",
    brief && briefStillValid(brief, meetings) ? `inför-brief ${whenShort(brief.stamp, now)}` : "ingen inför-brief",
  ];
}

/** The lines under a label: "Underlag  kundfil 16 dec", the rest indented to match. */
export const showContext = (label: string, lines: string[]) =>
  lines.forEach((l, i) => say(`${i ? " ".repeat(label.length) : dim(label)}  ${l}`));

/** Does the work and prints how it goes. Returns false if the brief couldn't be written. */
export async function prepare(
  bin: string,
  area: Area,
  areas: Area[],
  client: Client,
  focus?: string | null,
  agenda?: string | null,
): Promise<boolean> {
  const model = prepModel();
  const meetings = meetingsWith(area.meetings, client);
  const todo = meetings.filter((m) => !m.summary && m.transcript);
  if (todo.length) {
    say(dim(`Sammanfattar ${todo.length} ${todo.length === 1 ? "möte" : "möten"} med Claude (${model})…`));
    await inTurns(todo, 2, async (m) => {
      const t0 = Date.now();
      try {
        await summarize(bin, area, client, m, model);
        say(`${paint("✓", COLORS.ok)} ${whenShort(m.stamp)} ${dim(`· ${m.title} (${secs(t0)})`)}`);
      } catch (e) {
        say(paint(`✗ ${whenShort(m.stamp)}: ${(e as Error).message}`, COLORS.warn));
      }
    });
  }
  const sources = KINDS[area.kind].briefTools.length ? `, ${area.kind === "privat" ? "Notion" : "Linear och kundinsikter"} om de nås` : "";
  say(dim(`Skriver inför-brief med Claude (${model}): ${KINDS[area.kind].contactWord}fil, möten${sources}…`));
  const t0 = Date.now();
  try {
    const { path, denied } = await writeBrief(
      bin,
      { area, areas, client, meetings: meetingsWith(area.meetings, client), focus: focus ?? null, agenda: agenda ?? null },
      new Date(),
      model,
    );
    say(`${paint("✓", COLORS.ok)} Inför-brief: ${tilde(path)} ${dim(`(${secs(t0)})`)}`);
    if (denied.length) say(dim(`  Nekat, bara läsning är tillåten: ${denied.join(", ")}`));
    return true;
  } catch (e) {
    say(paint(`✗ Inför-brief: ${(e as Error).message}`, COLORS.warn));
    return false;
  }
}

/** `viska förbered <kontakt> [--område <id>]`. */
export async function prepareCommand(wanted?: string, areaId?: string): Promise<number> {
  const config = loadConfig();
  const areas = areasOf(config);
  if (!wanted) {
    say("Vilken kontakt? viska förbered <namn> [--område <id>]");
    return 1;
  }
  const hit = findContact(areas, wanted, areaId);
  if ("error" in hit) {
    say(paint(`✗ ${hit.error}`, COLORS.warn));
    return 1;
  }
  const { area, client } = hit.found;
  const bin = find("claude");
  if (!bin) {
    say(paint("✗ Claude Code saknas: https://claude.com/claude-code", COLORS.warn));
    return 1;
  }
  say(`${client.name} ${dim(`· ${area.name}`)}`);
  showContext("Före", contextLines(area, client));
  say();
  const ok = await prepare(bin, area, areas, client);
  say();
  showContext("Nu  ", contextLines(area, client));
  return ok ? 0 : 1;
}
