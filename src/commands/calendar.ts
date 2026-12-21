// `viska nyckel`: puts the user's Composio API key in the macOS keychain, typed into the `security` program itself,
// so it never passes through Viska, a command line or a chat.
// `viska kalender`: links each Google Calendar connected in Composio to an area (Kunder, Privat, or a new
// Jobb area), suggested from the calendar's address.
// And today's meetings across the linked calendars, classified, for the start screen.

import { spawn } from "node:child_process";
import { type Area, type AreaConfig, isOwn } from "../areas.js";
import { type CalEvent, composioKey, eventsToday, KEYCHAIN_SERVICE, listCalendarAccounts } from "../calendar/composio.js";
import { type Classified, classify, domainOf, PUBLIC_DOMAINS, slugOf } from "../calendar/classify.js";
import { areasOf, type Config, loadConfig, saveConfig } from "../config.js";
import { readLine } from "../start/input.js";
import { bold, COLORS, dim, paint, waitKey } from "../ui/term.js";

const say = (line = "") => process.stdout.write(`  ${line}\n`);

export async function keyCommand(): Promise<number> {
  if (process.platform !== "darwin") {
    say("Nyckeln sparas i macOS nyckelring; på andra datorer: sätt VISKA_COMPOSIO_KEY.");
    return 1;
  }
  say("Klistra in din Composio-nyckel (dashboard.composio.dev → Settings → API keys).");
  say(dim("Den skrivs direkt till nyckelringen och syns inte på skärmen."));
  const code = await new Promise<number>((resolve) => {
    const child = spawn("security", ["add-generic-password", "-U", "-s", KEYCHAIN_SERVICE, "-a", "viska", "-w"], { stdio: "inherit" });
    child.on("exit", (c) => resolve(c ?? 1));
    child.on("error", () => resolve(1));
  });
  say(code === 0 ? `${paint("✓", COLORS.ok)} Sparad. Nästa: viska kalender` : paint("✗ Nyckeln sparades inte.", COLORS.warn));
  return code === 0 ? 0 : 1;
}

/** Which area a calendar address most likely belongs to: one where it is "us", else Privat for a public address. */
export function suggestArea(areas: AreaConfig[], email: string): AreaConfig | null {
  return areas.find((a) => isOwn(a, email)) ?? (PUBLIC_DOMAINS.has(domainOf(email)) ? (areas.find((a) => a.kind === "privat") ?? null) : null);
}

/** Links a calendar to an area: the account, and the address as one of "us" if it isn't already. Pure. */
export function linkCalendar(areas: AreaConfig[], areaId: string, account: string, email: string | null): AreaConfig[] {
  return areas.map((a) => {
    if (a.id !== areaId) return a.calendar === account ? { ...a, calendar: undefined } : a;
    const own = email && !isOwn(a, email) ? [...a.own, email] : a.own;
    return { ...a, calendar: account, own };
  });
}

export async function calendarCommand(): Promise<number> {
  const config = loadConfig();
  const key = composioKey();
  if (!key) {
    say(paint("✗ Ingen Composio-nyckel: viska nyckel", COLORS.warn));
    return 1;
  }
  let accounts: { id: string; email: string | null }[];
  try {
    const list = await listCalendarAccounts(key);
    accounts = await Promise.all(
      list.map(async (a) => ({ id: a.id, email: await eventsToday(key, a.id).then((r) => r.calendar, () => null) })),
    );
  } catch (e) {
    say(paint(`✗ ${(e as Error).message}`, COLORS.warn));
    return 1;
  }
  if (!accounts.length) {
    say("Inga Google-kalendrar kopplade i Composio. Koppla dem där och kör viska kalender igen.");
    return 1;
  }
  let areas = config.areas;
  for (const acc of accounts) {
    const label = acc.email ?? acc.id;
    const guess = acc.email ? suggestArea(areas, acc.email) : null;
    say();
    say(`${bold(label)} ${dim(guess ? `· troligen ${guess.name}` : "")}`);
    areas.forEach((a, i) => say(`${paint(String(i + 1), COLORS.ok)}  ${a.name}${a.calendar === acc.id ? dim(" (kopplad nu)") : ""}`));
    say(`${paint("n", COLORS.ok)}  nytt jobbområde   ${paint("h", COLORS.ok)}  hoppa över${guess ? `   ${paint("↵", COLORS.ok)}  ${guess.name}` : ""}`);
    const key2 = await waitKey([...areas.map((_, i) => String(i + 1)), "n", "h", ...(guess ? ["enter"] : []), "q"]);
    if (key2 === "q" || key2 === "ctrl-c") break;
    if (key2 === "h") continue;
    let target: AreaConfig | undefined = key2 === "enter" ? (guess ?? undefined) : areas[Number(key2) - 1];
    if (key2 === "n") {
      const name = await readLine("  Företagets namn: ");
      if (!name) continue;
      target = { id: `jobb-${slugOf(name)}`, name: `Jobb: ${name}`, kind: "jobb", own: acc.email && !PUBLIC_DOMAINS.has(domainOf(acc.email)) ? [domainOf(acc.email)] : [] };
      areas = [...areas, target];
    }
    if (!target) continue;
    areas = linkCalendar(areas, target.id, acc.id, acc.email);
    say(`${paint("✓", COLORS.ok)} ${label} → ${target.name}`);
  }
  saveConfig({ ...config, areas });
  say();
  say(dim("Sparat. viska visar nu dagens möten när du startar."));
  return 0;
}

export type TodayResult = { meetings: Classified[]; problems: string[] };

/** Today's meetings from every linked calendar, each in its area, in time order. Never throws. */
export async function todaysMeetings(config: Config = loadConfig(), now = new Date()): Promise<TodayResult> {
  const areas = areasOf(config).filter((a): a is Area & { calendar: string } => !!a.calendar);
  if (!areas.length) return { meetings: [], problems: [] };
  const key = composioKey();
  if (!key) return { meetings: [], problems: ["Ingen Composio-nyckel: viska nyckel"] };
  const problems: string[] = [];
  const lists = await Promise.all(
    areas.map((a) =>
      eventsToday(key, a.calendar, now).then(
        (r) => r.events.filter((e: CalEvent) => !e.allDay).map((e) => classify(e, a)),
        (e: Error) => {
          problems.push(`${a.name}: ${e.message}`);
          return [] as Classified[];
        },
      ),
    ),
  );
  return { meetings: lists.flat().sort((x, y) => x.event.start.getTime() - y.event.start.getTime()), problems };
}
