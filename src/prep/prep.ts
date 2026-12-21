// Before a meeting (viska förbered, or after the start screen), with Opus on the user's subscription:
//   1. every earlier meeting with the contact that has no summary gets one (sammanfattning.md in its folder),
//      from the transcript alone, with no tools at all
//   2. a brief for today (~/Viska/<område>/kontakter/<namn>/inför-<datum tid>.md) from the area's background, the
//      contact file and those meetings, plus what the area may read (Linear for Kunder,
//      the Notion job tracker for Privat), strictly read-only
// The cards then start the meeting knowing all of it. Nothing here writes outside ~/Viska; Claude itself writes
// nothing: Viska saves what it answers. Only the one area's material goes in.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Area, areaBackground, KINDS } from "../areas.js";
import { type Client, fill } from "../cards/context.js";
import { briefDir, cutMiddle, historyText, type PastMeeting } from "../cards/history.js";
import { stamp } from "../meeting/session.js";
import { claudeOnce } from "./once.js";

export const prepModel = () => process.env.VISKA_PREP_MODEL ?? "opus";

/** What a client brief may use without asking (KINDS has each area's own list): reading only. */
export const READ_ONLY_TOOLS = KINDS.kunder.briefTools;

/**
 * Refused even if the user's own settings allow them. dontAsk already refuses everything not allowed above; this is
 * the second lock, for tools that write, send or run things (Composio's execute tool can do all three).
 */
export const NEVER_TOOLS = [
  "Bash",
  "Edit",
  "Write",
  "NotebookEdit",
  ...["save", "create", "update", "delete", "send", "draft", "reply", "forward", "trash", "move", "share", "post", "write", "merge", "batch", "upload"].flatMap(
    (w) => [`mcp__*${w}*`, `mcp__*${w.toUpperCase()}*`],
  ),
  "mcp__*EXECUTE*",
  "mcp__*execute*",
  "mcp__*WORKBENCH*",
  "mcp__*BASH*",
  "mcp__*PROXY*",
  "mcp__*MANAGE*",
];

const today = (d: Date) => d.toLocaleDateString("sv-SE");

/** Writes sammanfattning.md for one meeting from its transcript. */
export async function summarize(bin: string, area: Area, client: Client, m: PastMeeting, model = prepModel()): Promise<string> {
  const input = fill("sammanfatta.md", {
    roll: KINDS[area.kind].role,
    kund: client.name,
    titel: `${m.title} (${m.stamp})`,
    transkript: cutMiddle(m.transcript ?? "", 150_000),
  });
  const { result } = await claudeOnce(bin, ["--model", model, "--tools", "", "--strict-mcp-config"], input, m.dir);
  const path = join(m.dir, "sammanfattning.md");
  writeFileSync(path, `_Sammanfattat av Claude (${model}) ${today(new Date())}, från transkriptet. Ändra gärna._\n\n${result}\n`);
  return path;
}

/** What the brief and the prep chat may touch: nothing at all, or the area's read tools by name in dontAsk mode,
 * with everything that writes, sends or runs refused as well. Last in the arguments: the lists take every value
 * after them. */
export function readOnlyTools(area: Area): string[] {
  const tools = KINDS[area.kind].briefTools;
  if (!tools.length) return ["--tools", "", "--strict-mcp-config"];
  return ["--tools", "", "--permission-mode", "dontAsk", "--allowedTools", ...tools, "--disallowedTools", ...NEVER_TOOLS];
}

/** The arguments for the brief: the model, then what it may touch. */
export const briefArgs = (area: Area, model: string): string[] => ["--model", model, ...readOnlyTools(area)];

export type BriefInput = {
  area: Area;
  areas: Area[];
  client: Client;
  meetings: PastMeeting[];
  focus?: string | null;
  /** The user's agenda for the meeting, as agendaPrompt() writes it. */
  agenda?: string | null;
};

/** Writes today's brief for the contact; returns where, and which tools were refused. */
export async function writeBrief(bin: string, b: BriefInput, now = new Date(), model = prepModel()): Promise<{ path: string; denied: string[] }> {
  const rules = KINDS[b.area.kind];
  const input = fill("brief.md", {
    datum: today(now),
    roll: rules.role,
    källor: rules.briefSources
      ? `If you have these tools, also use them, read-only:\n${rules.briefSources}\nNever create, change, send or delete anything, anywhere. If a tool isn't there or is refused, carry on without it and say so under Källor.`
      : "You have no tools: use only what is below.",
    extra: rules.briefExtra,
    namn: b.client.name,
    fokus: b.focus || "Inget sagt.",
    agenda: b.agenda || "Ingen agenda.",
    bakgrund: areaBackground(b.area, b.areas),
    kund: readFileSync(b.client.path, "utf8").trim(),
    historik: historyText(b.meetings, 80_000).text,
  });
  const dir = briefDir(b.area.contacts, b.client);
  mkdirSync(dir, { recursive: true });
  const { result, denied } = await claudeOnce(bin, briefArgs(b.area, model), input, dir);
  const path = join(dir, `inför-${stamp(now)}.md`);
  const footer = denied.length ? `\n\n_Nekades under förberedelsen: ${denied.join(", ")}._` : "";
  writeFileSync(path, `${result}${footer}\n`);
  return { path, denied };
}

/** Runs jobs at most `n` at a time. */
export async function inTurns<T>(items: T[], n: number, job: (t: T) => Promise<void>) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(n, queue.length) }, async () => {
      for (let t = queue.shift(); t !== undefined; t = queue.shift()) await job(t);
    }),
  );
}
