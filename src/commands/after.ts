// After a meeting: the plan (unattended, no tools), the checklist, then Claude Code with the user. Runs by itself
// when a recording ends, and as `viska efter [mapp]` for any saved meeting, imported ones too.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type Area, areaOf, KINDS } from "../areas.js";
import { areasOf, type Config, loadConfig } from "../config.js";
import { type HandoverInfo, launchClaude, renderChecklist, renderEmail, writeHandover } from "../after/handover.js";
import { makePlan, meetingFiles, type Plan, savedPlan } from "../after/plan.js";
import { prepModel } from "../prep/prep.js";
import { find } from "../tools.js";
import { COLORS, dim, paint, screen, tilde, waitKey } from "../ui/term.js";

const say = (line = "") => process.stdout.write(`  ${line}\n`);

/** The newest meeting folder with a transcript, in any area. */
export function newestMeeting(areas: Area[]): string | null {
  const all = areas.flatMap((a) =>
    existsSync(a.meetings)
      ? readdirSync(a.meetings)
          .filter((n) => /^\d{4}-\d{2}-\d{2} \d{4}(-\d+)?$/.test(n) && existsSync(join(a.meetings, n, "transkript.md")))
          .map((n) => ({ n, dir: join(a.meetings, n) }))
      : [],
  );
  return all.sort((x, y) => x.n.localeCompare(y.n)).at(-1)?.dir ?? null;
}

/** The checklist: returns which actions were ticked, or null for "later". */
async function checklist(title: string, plan: Plan): Promise<boolean[] | null> {
  const ticked = plan.actions.map((a) => a.on);
  const size = () => ({ cols: process.stdout.columns || 80, rows: process.stdout.rows || 24 });
  screen.enter();
  try {
    for (;;) {
      const { cols, rows } = size();
      screen.draw(renderChecklist(title, plan, ticked, cols, rows));
      const digits = plan.actions.map((_, i) => String(i + 1));
      const key = await waitKey([...digits, ...(plan.email ? ["m"] : []), "enter", "q"]);
      if (key === "q" || key === "ctrl-c") return null;
      if (key === "enter") return plan.actions.length ? ticked : null;
      if (key === "m") {
        screen.draw(renderEmail(plan, size().cols).slice(0, size().rows));
        await waitKey([]);
        continue;
      }
      const i = Number(key) - 1;
      ticked[i] = !ticked[i];
    }
  } finally {
    screen.leave();
  }
}

/** The whole step for one meeting folder. */
export async function afterMeeting(dir: string, config: Config = loadConfig()): Promise<number> {
  const bin = find("claude");
  if (!bin) {
    say(dim("Inget efterarbete: Claude Code saknas (viska kolla)."));
    return 1;
  }
  const area = areaOf(areasOf(config), dir);
  if (!area) {
    say(paint("✗ Mötet ligger inte i något område (~/Viska/<område>/möten).", COLORS.warn));
    return 1;
  }
  const m = meetingFiles(dir, area);
  let plan = savedPlan(dir, KINDS[area.kind].actions);
  if (!plan) {
    const model = prepModel();
    say(dim(`Claude (${model}) läser mötet och föreslår vad som ska göras…`));
    const t0 = Date.now();
    try {
      plan = await makePlan(bin, m, area, model);
    } catch (e) {
      say(paint(`✗ Efterarbetet: ${(e as Error).message}`, COLORS.warn));
      return 1;
    }
    say(`${paint("✓", COLORS.ok)} Sammanfattning och förslag ${dim(`(${Math.round((Date.now() - t0) / 1000)} s)`)}`);
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    say(`Förslagen ligger i ${tilde(join(dir, "efter"))}.`);
    return 0;
  }
  const ticked = await checklist(m.title, plan);
  if (!ticked || !ticked.some(Boolean)) {
    say(`${dim("Inget startat. Allt ligger i")} ${tilde(join(dir, "efter"))}${dim(": viska efter när du vill fortsätta.")}`);
    return 0;
  }
  const info = JSON.parse(readFileSync(join(dir, "möte.json"), "utf8"));
  const clientFile = info.clientSlug ? join(area.contacts, `${info.clientSlug}.md`) : null;
  const h: HandoverInfo = {
    dir,
    kind: area.kind,
    areaDir: area.dir,
    title: m.title,
    clientName: m.clientName,
    clientFile: clientFile && existsSync(clientFile) ? clientFile : null,
    prototypes: info.prototypes,
  };
  writeHandover(h, plan, ticked);
  const model = process.env.VISKA_HANDOVER_MODEL ?? "opus";
  say(dim(`Öppnar Claude Code (${model}) i mötets mapp. Avsluta med /exit när ni är klara.`));
  say();
  const code = await launchClaude(bin, h, model);
  say();
  const done = join(dir, "efter", "gjort.md");
  say(existsSync(done) ? `${paint("✓", COLORS.ok)} Gjort: ${tilde(done)}` : dim(`Claude Code avslutades (${code}).`));
  return 0;
}

/** `viska efter [mapp]`: the newest meeting if no folder is given. */
export async function afterCommand(folder?: string): Promise<number> {
  const config = loadConfig();
  const dir = folder ? resolve(folder) : newestMeeting(areasOf(config));
  if (!dir || !existsSync(join(dir, "möte.json"))) {
    say(folder ? `Hittar inget möte i ${folder}.` : `Inga sparade möten i ${tilde(config.root)}.`);
    return 1;
  }
  say(`${dim("Möte:")} ${tilde(dir)}`);
  return afterMeeting(dir, config);
}
