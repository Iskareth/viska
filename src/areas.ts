// Viska's areas: the parts of the user's life it keeps apart.
//   Kunder        his own business: meetings with clients and leads
//   Privat        his own: the job search now (interviews, recruiters, companies he applied to)
//   Jobb          one area per employer, later: colleagues (internal) and customers (external)
// Each area has its own folder: ~/Viska/<område>/möten, kontakter/ (one file per client, company or colleague,
// and its briefs) and om.md (what the cards should know: what the business offers, the user himself, the employer).
// Cards, briefs and history only ever see one area, and within it one contact. The one thing that crosses is
// The user's own profile (Privat's om.md) into a Jobb area. Client work and an employer never mix.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ActionKind } from "./after/plan.js";
import { repoFile } from "./repo.js";

export type AreaKind = "kunder" | "privat" | "jobb";

export type AreaConfig = {
  /** The folder's name: "kunder", "privat", "jobb-acme". */
  id: string;
  /** As shown: "Kunder", "Privat", "Jobb: Acme". */
  name: string;
  kind: AreaKind;
  /** Who counts as "us" here: email addresses ("isak@x.se") and domains ("mittbolag.se"). */
  own: string[];
  /** The Composio connected account (ca_…) of this area's calendar. */
  calendar?: string;
  /** Live cards in this area; on unless set to false. */
  cards?: boolean;
};

export type Area = AreaConfig & { dir: string; meetings: string; contacts: string; about: string };

export const DEFAULT_AREAS: AreaConfig[] = [
  { id: "kunder", name: "Kunder", kind: "kunder", own: ["mittbolag.se"] },
  { id: "privat", name: "Privat", kind: "privat", own: [] },
];

export const areaPaths = (root: string, a: AreaConfig): Area => {
  const dir = join(root, a.id);
  return { ...a, dir, meetings: join(dir, "möten"), contacts: join(dir, "kontakter"), about: join(dir, "om.md") };
};

/** What Viska does differently in each kind of area. The English texts go into Claude's prompts. */
export type KindRules = {
  /** Who the user is here and what the call usually is. */
  role: string;
  /** How the cards help in this kind of call. */
  cards: string;
  /** What a contact is here, in Swedish: "kund", "bolag", "kontakt". */
  contactWord: string;
  /** The follow-up actions offered after a meeting, and what each means. */
  actions: ActionKind[];
  actionHelp: string;
  /** Whether the follow-up proposes an email to the other side. */
  email: string | null;
  /** Viska's rules for the handover to Claude Code. */
  handover: string;
  /** What the brief may read besides Viska's own files, and how to describe it. */
  briefTools: string[];
  briefSources: string;
  /** Extra headings for the brief. */
  briefExtra: string;
  prototypes: boolean;
  /** Used when the area has no om.md of its own. */
  aboutDefault: string | null;
};

export const KINDS: Record<AreaKind, KindRules> = {
  kunder: {
    role: "This call is about {{förnamn}}'s own business, with a client or a lead. What the business does and offers is under \"The area\".",
    cards:
      'For "svar": can you build X, how does Y work, what does it cost. Answer from what the business can build. Never state prices for its work: the answer is that {{förnamn}} comes back with a proposal.',
    contactWord: "kund",
    actions: ["mejl", "linear", "underlag", "kundinsikter", "annat"],
    actionHelp: [
      '- "mejl": the follow-up email to the client (always propose one, unless the call made clear none is wanted).',
      '- "linear": things to build or fix that came up, as Linear issues; list them in items, one short title each.',
      '- "underlag": material we promised to send (a guide, a deck, a price model, a demo link). Made with the business\'s own templates.',
      '- "kundinsikter": new facts about the client for the client file.',
      '- "annat": anything else {{förnamn}} should do or decide.',
    ].join("\n"),
    email:
      'The follow-up email to the client, signed "{{förnamn}}". Warm, personal, specific to what was said, not salesy. Short: thank them, the few things agreed, what each side does next, any questions still open. No prices for the business\'s work unless agreed in the call.',
    handover: "overlamning-kunder.md",
    briefTools: [
      "mcp__claude_ai_Linear__list_*",
      "mcp__claude_ai_Linear__get_*",
      "mcp__claude_ai_Linear__search_*",
      "mcp__claude_ai_Claude_Docs__read",
      "mcp__claude_ai_Claude_Docs__query",
    ],
    briefSources:
      '- Linear: issues and projects about this client (search by the name), to see what is being built, what is done, and what waits on whom.',
    briefExtra: "",
    prototypes: true,
    aboutDefault: "kunder.md",
  },
  privat: {
    role: "This is {{förnamn}}'s own call, not his business's: usually his job search. It is an interview, a call with a recruiter, or a talk with someone at a company he has applied to.",
    cards:
      'For "fråga": good questions for {{förnamn}} to ask them (the role, the team, what success looks like, how they decide, next steps), and questions that fill gaps about the role. For "svar": when they ask {{förnamn}} something, the facts from his background to answer with, from "About {{förnamn}}": real projects, numbers exactly as stated there. Never invent experience, numbers or opinions; if nothing there answers it, say "Inget underlag: svara ärligt". For "ta upp": something from his background that fits what they just said.',
    contactWord: "bolag",
    actions: ["notion", "förberedelse", "uppgifter", "annat"],
    actionHelp: [
      '- "notion": update the company\'s rows in the Notion database "Job Outreach Tracker": status, who he met, next step, follow-up date.',
      '- "förberedelse": prep for the next round: the questions they asked and how he answered, what to sharpen, what to research before next time.',
      '- "uppgifter": what {{förnamn}} promised and by when (send a reference, a case, his CV), and dates they gave (when they get back).',
      '- "annat": anything else {{förnamn}} should do or decide.',
    ].join("\n"),
    email: null,
    handover: "overlamning-privat.md",
    briefTools: ["mcp__claude_ai_Notion__notion-search", "mcp__claude_ai_Notion__notion-fetch", "mcp__claude_ai_Notion__notion-query-data-sources"],
    briefSources:
      '- Notion: the database "Job Outreach Tracker", for this company\'s rows: the role, the job link, who he has contacted, status and notes.',
    briefExtra: "## Att lyfta fram\n(two or three things from {{förnamn}}'s background that fit this role best, with the facts to say)",
    prototypes: false,
    aboutDefault: null,
  },
  jobb: {
    role: "{{förnamn}} works at the company this area is about, as an employee. An internal meeting is with colleagues; an external one is with customers, partners or suppliers.",
    cards:
      'For "svar": answer from what is known about the company and the people in the call; when it isn\'t known, say so. Keep the company\'s internal matters out of anything meant for outsiders.',
    contactWord: "kontakt",
    actions: ["uppgifter", "mejl", "underlag", "annat"],
    actionHelp: [
      '- "uppgifter": what {{förnamn}} and others promised, and by when.',
      '- "mejl": a follow-up email, mainly after an external meeting.',
      '- "underlag": material promised (a document, a deck, a link).',
      '- "annat": anything else {{förnamn}} should do or decide.',
    ].join("\n"),
    email: 'A follow-up email, mainly after an external meeting, signed "{{förnamn}}". Plain and specific to what was said. After an internal meeting, propose one only if it was asked for.',
    handover: "overlamning-jobb.md",
    briefTools: [],
    briefSources: "",
    briefExtra: "",
    prototypes: false,
    aboutDefault: null,
  },
};

/** What the cards and the brief know about the area itself: its om.md, else the repo's default for the kind. */
export function aboutText(area: Area): string {
  if (existsSync(area.about)) return readFileSync(area.about, "utf8").trim();
  const d = KINDS[area.kind].aboutDefault;
  return d ? readFileSync(repoFile(d), "utf8").trim() : "Inget om området än.";
}

/** The user's own profile, which may come along into a Jobb area: Privat's om.md. */
export function aboutUser(areas: Area[]): string | null {
  const privat = areas.find((a) => a.kind === "privat");
  return privat && existsSync(privat.about) ? readFileSync(privat.about, "utf8").trim() : null;
}

/** Everything the area's prompts need to know about where they are. */
export function areaBackground(area: Area, areas: Area[]): string {
  const about = aboutText(area);
  if (area.kind === "privat") return `## About {{förnamn}}\n\n${about}`;
  if (area.kind === "jobb") {
    const me = aboutUser(areas);
    return `## About the company and {{förnamn}}'s role\n\n${about}${me ? `\n\n## About {{förnamn}}\n\n${me}` : ""}`;
  }
  return about;
}

/** Is this address one of "us" in the area? An entry with @ is an address, else a domain. */
export const isOwn = (area: Pick<AreaConfig, "own">, email: string) => {
  const e = email.toLowerCase();
  const domain = e.split("@")[1] ?? "";
  return area.own.some((o) => (o.includes("@") ? o.toLowerCase() === e : o.toLowerCase() === domain));
};

/** The area a meeting folder belongs to: the one whose möten folder holds it. */
export const areaOf = (areas: Area[], meetingDir: string) => areas.find((a) => meetingDir.startsWith(`${a.meetings}/`)) ?? null;
