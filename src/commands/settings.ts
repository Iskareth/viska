// `viska inställningar`: every setting, what it is now and how to change it. The settings live in
// ~/.viska/config.json; a few have their own command, the rest are changed here or in the file.
//
//   viska inställningar               shows them
//   viska inställningar öppna         opens the file in the text editor
//   viska inställningar kort på|av    live cards on or off
//   viska inställningar ord "<ord>"   the words Whisper should expect, comma-separated
//   viska inställningar namn "<namn>" whose meetings these are, as the prompts and emails use it

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { composioKey } from "../calendar/composio.js";
import { type Config, loadConfig, PATHS, saveConfig } from "../config.js";
import { findAppRepo } from "../proto/prototype.js";
import { find, listMics } from "../tools.js";
import { bold, COLORS, dim, paint, tilde, width } from "../ui/term.js";
import { resetUser, userName } from "../user.js";

const say = (line = "") => console.log(`  ${line}`);

export type Facts = { micName: string | null; composio: boolean; appRepo: string | null; name?: string };

/** One line per setting: its name, its value now, and the command that changes it. Pure, for the tests. */
export function settingsRows(c: Config, f: Facts): [string, string, string][] {
  const calendars = c.areas.map((a) => `${a.name}: ${a.calendar ? "kopplad" : "ingen"}`).join(", ");
  const words = c.vocabulary.length > 40 ? `${c.vocabulary.slice(0, 39)}…` : c.vocabulary;
  return [
    ["Namn", f.name ?? c.name ?? "från Mac-kontot", 'viska inställningar namn "…"'],
    ["Mikrofon", f.micName ? `[${c.mic}] ${f.micName}` : `nummer ${c.mic}`, "viska mikrofoner"],
    ["Mapp", tilde(c.root), "viska inställningar öppna"],
    ["Inkorg (agendor)", tilde(join(c.root, "inkorg")), "viska inställningar öppna"],
    ["Områden", c.areas.map((a) => a.name).join(", "), "viska inställningar öppna"],
    ["Kalendrar", calendars, "viska kalender"],
    ["Composio-nyckel", f.composio ? "sparad" : "saknas", "viska nyckel"],
    ["Kort", c.cards ? "på" : "av", `viska inställningar kort ${c.cards ? "av" : "på"}`],
    ["Ord för Whisper", words, 'viska inställningar ord "…"'],
    ["App-repo", f.appRepo ? tilde(f.appRepo) : "hittas inte", "viska inställningar öppna"],
    ["Prototyper från", c.protoBase, "viska inställningar öppna"],
  ];
}

function facts(c: Config): Facts {
  const ffmpeg = find("ffmpeg");
  let micName: string | null = null;
  try {
    micName = ffmpeg ? (listMics(ffmpeg).find((m) => m.index === c.mic)?.name ?? null) : null;
  } catch {}
  const { name, from } = userName();
  return { micName, composio: !!composioKey(), appRepo: findAppRepo(c.appRepo, homedir()), name: from === "inställning" ? name : `${name} (från ${from})` };
}

function show(c: Config) {
  const rows = settingsRows(c, facts(c));
  const nameW = Math.max(...rows.map(([n]) => width(n))) + 2;
  const valueW = Math.max(...rows.map(([, v]) => width(v))) + 3;
  say(`${bold("Inställningar")}  ${dim(tilde(PATHS.config))}`);
  say();
  for (const [name, value, how] of rows) say(`${name.padEnd(nameW)}${value.padEnd(valueW)}${paint(how, COLORS.ok)}`);
  say();
  say(dim("Allt annat: viska inställningar öppna (öppnar filen i din textredigerare)."));
}

export function settingsCommand(args: string[]): number {
  const c = loadConfig();
  const [what, ...rest] = args;
  if (!what) {
    show(c);
    return 0;
  }
  if (what === "öppna" || what === "oppna") {
    if (!existsSync(PATHS.config)) saveConfig(c); // write the defaults, so there is something to edit
    if (process.platform === "darwin") {
      execFileSync("open", ["-t", PATHS.config]);
      say(`${paint("✓", COLORS.ok)} Öppnade ${tilde(PATHS.config)}. Spara filen, så gäller det nästa gång du startar Viska.`);
    } else say(`Filen: ${PATHS.config}`);
    return 0;
  }
  if (what === "kort") {
    const on = rest[0] === "på" || rest[0] === "pa";
    if (!on && rest[0] !== "av") {
      say(paint("✗ Skriv viska inställningar kort på, eller kort av.", COLORS.warn));
      return 1;
    }
    saveConfig({ ...c, cards: on });
    say(`${paint("✓", COLORS.ok)} Korten är ${on ? "på" : "av"}.`);
    return 0;
  }
  if (what === "ord") {
    const words = rest.join(" ").trim();
    if (!words) {
      say(`Ord för Whisper: ${c.vocabulary}`);
      say(dim('Byt med: viska inställningar ord "Exempel El, offert, …"'));
      return 0;
    }
    saveConfig({ ...c, vocabulary: words });
    say(`${paint("✓", COLORS.ok)} Whisper väntar sig nu: ${words}`);
    return 0;
  }
  if (what === "namn") {
    const name = rest.join(" ").trim();
    if (!name) {
      say(`Namn: ${userName().name}`);
      say(dim('Byt med: viska inställningar namn "Förnamn Efternamn"'));
      return 0;
    }
    saveConfig({ ...c, name });
    resetUser();
    say(`${paint("✓", COLORS.ok)} Viska skriver nu för ${name}.`);
    return 0;
  }
  say(paint(`✗ Okänd inställning: ${what}. viska inställningar visar vad som finns.`, COLORS.warn));
  return 1;
}
