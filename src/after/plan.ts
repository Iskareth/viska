// Right after a meeting, unattended and with no tools: Opus reads the transcript and proposes the follow-up.
// Viska writes what it answers into the meeting's folder:
//   sammanfattning.md    the summary (also what later meetings with this client get)
//   efter/plan.json      the proposed actions, for the checklist
//   efter/mejl.html      the follow-up email to review, before any draft exists
//   efter/insikter.md    what is new about the client
// Nothing is sent or changed anywhere: that happens in the handover, with the user (handover.ts).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Agenda, agendaMarkdown } from "../agenda/agenda.js";
import { type Area, KINDS } from "../areas.js";
import { NAME as CARD_NAME, type Card } from "../cards/cards.js";
import { fill } from "../cards/context.js";
import { cutMiddle } from "../cards/history.js";
import { clock } from "../meeting/transcript.js";
import { claudeOnce } from "../prep/once.js";
import { prepModel } from "../prep/prep.js";

/** Every kind of follow-up action; each area offers some of them (KINDS in areas.ts). */
export const ACTION_KINDS = ["mejl", "linear", "underlag", "kundinsikter", "notion", "förberedelse", "uppgifter", "annat"] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];
export const ACTION_LABEL: Record<ActionKind, string> = {
  mejl: "Mejl",
  linear: "Linear",
  underlag: "Underlag",
  kundinsikter: "Kundinsikter",
  notion: "Notion",
  förberedelse: "Förberedelse",
  uppgifter: "Uppgifter",
  annat: "Annat",
};

export type Action = { kind: ActionKind; title: string; detail: string; on: boolean; items: string[] };
export type Email = { to: string; subject: string; html: string };
export type Plan = { summary: string; actions: Action[]; email: Email | null; insights: string };

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const cut = (s: string, n: number) => ([...s].length <= n ? s : `${[...s].slice(0, n - 1).join("").trimEnd()}…`);

/** Claude's answer as a plan, with only the action kinds this area offers. The JSON may sit in a code block;
 * anything unusable gives null. */
export function parsePlan(reply: string, allowed: readonly ActionKind[] = ACTION_KINDS): Plan | null {
  const from = reply.indexOf("{");
  const to = reply.lastIndexOf("}");
  if (from < 0 || to <= from) return null;
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(reply.slice(from, to + 1));
  } catch {
    return null;
  }
  const summary = str(data.summary);
  if (!summary) return null;
  const actions = (Array.isArray(data.actions) ? data.actions : []).flatMap((a): Action[] => {
    const kind = str(a?.kind).toLowerCase() as ActionKind;
    const title = str(a?.title);
    if (!allowed.includes(kind) || !title) return [];
    const items = Array.isArray(a.items) ? a.items.map(str).filter(Boolean).slice(0, 12) : [];
    return [{ kind, title: cut(title, 70), detail: str(a.detail), on: a.on === true, items }];
  });
  const e = data.email as Record<string, unknown> | null | undefined;
  const email = e && str(e.html) ? { to: str(e.to), subject: str(e.subject) || "Tack för i dag", html: str(e.html) } : null;
  return { summary, actions: actions.slice(0, 6), email, insights: str(data.insights) };
}

/** The cards from möte.json as lines for the prompt. */
const cardLines = (cards: Card[] | undefined) =>
  cards?.length
    ? cards.map((c) => `- [${clock(c.at)}] ${CARD_NAME[c.kind]}: ${c.text}${c.detail ? ` ${c.detail}` : ""}`).join("\n")
    : "Inga.";

export type MeetingFiles = {
  dir: string;
  title: string;
  clientName: string | null;
  clientText: string;
  cards?: Card[];
  focus: string | null;
  meetingKind: string | null;
  /** The user's agenda with what the call covered, if he had one. */
  agenda?: Agenda | null;
};

/** Reads what the plan needs from a meeting folder; the contact file comes from the meeting's own area. */
export function meetingFiles(dir: string, area: Area): MeetingFiles {
  const info = JSON.parse(readFileSync(join(dir, "möte.json"), "utf8"));
  const clientPath = info.clientSlug ? join(area.contacts, `${info.clientSlug}.md`) : null;
  const clientText = clientPath && existsSync(clientPath) ? readFileSync(clientPath, "utf8").trim() : "Ingen kontaktfil.";
  return {
    dir,
    title: info.title ?? dir,
    clientName: info.client ?? null,
    clientText,
    cards: info.cards,
    focus: info.focus ?? null,
    meetingKind: info.meetingKind ?? null,
    agenda: info.agenda ?? null,
  };
}

/** Wraps the email body as a whole HTML file, for reading in a browser and for the draft. */
export const emailFile = (e: Email) =>
  `<!doctype html>\n<html lang="sv"><head><meta charset="utf-8"><title>${e.subject.replace(/</g, "&lt;")}</title></head>\n<body>\n<!-- Till: ${e.to.replace(/--/g, "")} -->\n<!-- Ämne: ${e.subject.replace(/--/g, "")} -->\n${e.html}\n</body></html>\n`;

/** Runs the plan and writes its files. Returns the plan. */
export async function makePlan(bin: string, m: MeetingFiles, area: Area, model = prepModel()): Promise<Plan> {
  const rules = KINDS[area.kind];
  const transcript = readFileSync(join(m.dir, "transkript.md"), "utf8");
  const input = fill("efter.md", {
    roll: rules.role,
    åtgärder: rules.actionHelp,
    mejl: rules.email
      ? `email: ${rules.email} The body as HTML paragraphs (<p>, and <ul><li> for a short list), in Swedish. Written the way {{förnamn}} would write it after the call, not generic or AI-sounding. No em dashes. to: the person's name as said in the call (never an invented address). subject: short and plain. Or null when no email fits.`
      : "email: always null in this area.",
    kund: m.clientText,
    titel: `${m.title}${m.meetingKind ? ` (${m.meetingKind === "intern" ? "internt" : "externt"} möte)` : ""}`,
    fokus: m.focus || "Inget sagt.",
    agenda: m.agenda?.items?.length ? agendaMarkdown(m.agenda, clock) : "Ingen agenda.",
    transkript: cutMiddle(transcript, 160_000),
    kort: cardLines(m.cards),
  });
  const { result } = await claudeOnce(bin, ["--model", model, "--tools", "", "--strict-mcp-config"], input, m.dir);
  const plan = parsePlan(result, rules.actions);
  if (!plan) throw new Error("svaret gick inte att läsa som en plan");
  if (!rules.email) plan.email = null;
  const out = join(m.dir, "efter");
  mkdirSync(out, { recursive: true });
  const today = new Date().toLocaleDateString("sv-SE");
  writeFileSync(join(m.dir, "sammanfattning.md"), `_Sammanfattat av Claude (${model}) ${today}, efter mötet. Ändra gärna._\n\n${plan.summary}\n`);
  writeFileSync(join(out, "plan.json"), `${JSON.stringify(plan, null, 2)}\n`);
  if (plan.email) writeFileSync(join(out, "mejl.html"), emailFile(plan.email));
  if (plan.insights) writeFileSync(join(out, "insikter.md"), `# Nytt om kontakten\n\n${plan.insights}\n`);
  return plan;
}

/** A plan made earlier for this meeting, if there is one. */
export function savedPlan(dir: string, allowed: readonly ActionKind[] = ACTION_KINDS): Plan | null {
  const path = join(dir, "efter", "plan.json");
  if (!existsSync(path)) return null;
  try {
    return parsePlan(readFileSync(path, "utf8"), allowed);
  } catch {
    return null;
  }
}
