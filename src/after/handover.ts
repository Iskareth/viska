// After the plan (plan.ts): the user ticks what he wants in a checklist, Viska writes överlämning.md and opens
// Claude Code (Opus) in the same terminal, interactively, with the meeting folder as its working directory and
// Viska's rules for the follow-up in that area appended to its system prompt (context/overlamning-<kind>.md). Claude asks before
// anything is sent or changed; the user answers. This is the one place Viska hands over to a Claude that acts, and
// it only does so with him there.

import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type AreaKind, KINDS } from "../areas.js";
import { repoFile } from "../repo.js";
import type { PrototypeRecord } from "../meeting/session.js";
import { ACTION_LABEL, type Action, type Plan } from "./plan.js";
import { bold, COLORS, dim, paint, width, wrap } from "../ui/term.js";
import { personalise } from "../user.js";

/** The email's HTML as plain text, for reading it in the terminal. */
export function htmlText(html: string): string {
  return html
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\s*li[^>]*>/gi, "\n- ")
    .replace(/<\/\s*(p|div|ul|ol|h\d)\s*>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const rule = (cols: number) => ` ${dim("─".repeat(Math.max(10, cols - 2)))}`;
const cut = (s: string, w: number) => ([...s].length <= w ? s : `${[...s].slice(0, Math.max(1, w - 1)).join("")}…`);

/** One action in the checklist: what it is, and for Linear the issues it would make. */
const actionText = (a: Action) => (a.items.length ? `${a.title}: ${a.items.join(", ")}` : a.title);

/** The checklist screen: the summary's first lines, then the actions to tick. */
export function renderChecklist(title: string, plan: Plan, ticked: boolean[], cols: number, rows: number): string[] {
  const inner = Math.max(30, cols - 2);
  const head = [` ${bold("Efter mötet")} ${dim(`· ${title}`)}`, rule(cols)];
  const labelWidth = Math.max(...plan.actions.map((a) => ACTION_LABEL[a.kind].length), 4);
  const actions = plan.actions.length
    ? plan.actions.map((a, i) => {
        const box = ticked[i] ? paint("[x]", COLORS.ok) : dim("[ ]");
        const label = paint(ACTION_LABEL[a.kind].padEnd(labelWidth), ticked[i] ? COLORS.Du : COLORS.Kund);
        const prefix = ` ${box} ${i + 1}  ${label}  `;
        return `${prefix}${cut(actionText(a), inner - width(prefix) + 1)}`;
      })
    : [` ${dim("Inget att göra just nu.")}`];
  const keys = plan.actions.length
    ? `1–${plan.actions.length} bocka${plan.email ? " · m mejlet" : ""} · ↵ starta Claude · q senare`
    : "q klart";
  const foot = [rule(cols), ` ${dim(keys)}`];
  const ask = [rule(cols), ` ${dim("Vad ska Claude göra nu?")}`, ...actions];

  // The summary gets what room is left, bullet by bullet.
  const room = Math.max(2, rows - head.length - ask.length - foot.length);
  const summary = plan.summary
    .split("\n")
    .filter((l) => l.trim())
    .flatMap((l) =>
      l.startsWith("#")
        ? [` ${dim(l.replace(/^#+\s*/, ""))}`]
        : wrap(l.replace(/^\s*[-*]\s*/, "• "), inner - 2).map((t, i) => ` ${i ? "  " : ""}${t}`),
    );
  const shown = summary.length > room ? [...summary.slice(0, room - 1), ` ${dim("… hela i sammanfattning.md")}`] : summary;
  return [...head, ...shown, ...ask, ...foot];
}

/** The email as it would be drafted, for the m key. */
export function renderEmail(plan: Plan, cols: number): string[] {
  const e = plan.email;
  if (!e) return [];
  const inner = Math.max(30, cols - 2);
  const body = htmlText(e.html)
    .split("\n")
    .flatMap((p) => (p.trim() ? wrap(p, inner - 2).map((t) => `  ${t}`) : [""]));
  return [
    ` ${bold("Mejlet")} ${dim("· förslag, inget utkast finns än")}`,
    rule(cols),
    ` ${dim("Till:")} ${e.to || "?"}`,
    ` ${dim("Ämne:")} ${e.subject}`,
    "",
    ...body,
    rule(cols),
    ` ${dim("Claude visar det igen och ändrar det med dig innan något utkast skapas. Valfri tangent: tillbaka.")}`,
  ];
}

export type HandoverInfo = {
  dir: string;
  /** The meeting's area: decides the rules, and the one folder besides the meeting Claude may reach. */
  kind: AreaKind;
  areaDir: string;
  title: string;
  clientName: string | null;
  clientFile: string | null;
  prototypes?: PrototypeRecord[];
};

/** överlämning.md: what Claude Code reads first. */
export function writeHandover(h: HandoverInfo, plan: Plan, ticked: boolean[]): string {
  const files = [
    ["transkript.md", "hela samtalet (renskrivet med KB-Whisper large om det fanns). Du = {{förnamn}}, Kund = kundens sida"],
    ["sammanfattning.md", "sammanfattningen"],
    ["efter/mejl.html", "förslaget till mejl. Inget utkast finns än"],
    ["efter/insikter.md", "det som är nytt om kunden"],
    ["möte.json", "längd, markeringar och korten från mötet"],
    ["kort-underlag.md", "vad korten visste under mötet: kundfilen, inför-briefen och tidigare möten"],
  ].filter(([f]) => existsSync(join(h.dir, f as string)));
  const step = (a: Action, i: number) =>
    [`${i}. **${ACTION_LABEL[a.kind]}: ${a.title}**${a.detail ? ` ${a.detail}` : ""}`, ...a.items.map((t) => `   - ${t}`)].join("\n");
  const chosen = plan.actions.filter((_, i) => ticked[i]);
  const rest = plan.actions.filter((_, i) => !ticked[i]);
  const md = [
    `# Överlämning: ${h.title}`,
    "",
    `Mötesmapp: ${h.dir}`,
    h.clientName
      ? `Med: ${h.clientName}${h.clientFile ? ` (${KINDS[h.kind].contactWord}fil: ${h.clientFile})` : ""}`
      : "Ingen kontakt vald för mötet.",
    "",
    "## Filer i mappen",
    "",
    ...files.map(([f, what]) => `- \`${f}\`: ${what}`),
    "",
    "## {{förnamn}} bockade i: gör de här, i den här ordningen",
    "",
    ...(chosen.length ? chosen.map((a, i) => step(a, i + 1)) : ["Inget."]),
    "",
    ...(rest.length ? ["## Inte valt nu", "", ...rest.map((a) => `- ${ACTION_LABEL[a.kind]}: ${a.title}`), ""] : []),
    ...(h.prototypes?.length
      ? [
          "## Prototyper från mötet",
          "",
          "Byggda med påhittade data i egna worktrees av app-repot. Grenarna pushas aldrig; blir idén av byggs den på riktigt.",
          "",
          ...h.prototypes.map(
            (p) => `- ${p.idea || p.slug}: \`${p.dir}\`, gren \`${p.branch}\`, sidan /proto/${p.slug} (${p.state}${p.message ? `: ${p.message}` : ""})`,
          ),
          "",
        ]
      : []),
  ].join("\n");
  const path = join(h.dir, "överlämning.md");
  writeFileSync(path, personalise(md));
  return path;
}

/** The arguments for Claude Code: the prompt first (--add-dir takes several values), Opus, the area's rules. */
export function handoverArgs(h: HandoverInfo, model: string): string[] {
  // The area's rules, with the name filled in, next to the meeting's other files.
  const rules = KINDS[h.kind].handover;
  if (existsSync(h.dir)) writeFileSync(join(h.dir, rules), personalise(readFileSync(repoFile(rules), "utf8")));
  return [
    "Mötet är slut. Läs överlämning.md och gör det jag bockade i, ett i taget. Visa mig och fråga innan du skickar, skapar eller ändrar något utanför mötesmappen.",
    "--model",
    model,
    "--append-system-prompt-file",
    join(h.dir, rules),
    "--add-dir",
    h.areaDir,
    "--name",
    `Viska: ${h.title}`,
  ];
}

/** Opens Claude Code in this terminal and waits until the user leaves it. */
export function launchClaude(bin: string, h: HandoverInfo, model: string): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(bin, handoverArgs(h, model), { cwd: h.dir, stdio: "inherit" });
    child.on("error", () => resolve(127));
    child.on("exit", (code) => resolve(code ?? 0));
  });
}
