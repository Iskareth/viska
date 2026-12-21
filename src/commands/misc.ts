// The small commands: choosing the microphone, and the clean pass again over a saved meeting.

import { existsSync, readdirSync } from "node:fs";
import { basename } from "node:path";
import { areasOf, loadConfig, modelPath, saveConfig } from "../config.js";
import { cleanPass, latestMeeting } from "../meeting/after.js";
import { find, listMics } from "../tools.js";
import { COLORS, dim, paint, tilde } from "../ui/term.js";

const say = (line = "") => console.log(`  ${line}`);

/** `viska mikrofoner`: the inputs, with the one in use marked. `viska mikrofon 2`: use number 2. */
export function mics(choose?: string): number {
  const ffmpeg = find("ffmpeg");
  if (!ffmpeg) {
    say("ffmpeg saknas: viska installera");
    return 1;
  }
  const list = listMics(ffmpeg);
  const config = loadConfig();
  if (choose !== undefined) {
    const mic = list.find((m) => m.index === choose);
    if (!mic) {
      say(paint(`✗ Ingen mikrofon nummer ${choose}.`, COLORS.warn));
      return 1;
    }
    saveConfig({ ...config, mic: choose });
    say(`${paint("✓", COLORS.ok)} Spelar in med [${mic.index}] ${mic.name}`);
    return 0;
  }
  if (!list.length) say("Hittar inga mikrofoner. Har terminalen tillåtelse att använda mikrofonen?");
  for (const m of list) say(`${m.index === config.mic ? paint("●", COLORS.ok) : dim("○")} [${m.index}] ${m.name}`);
  say(dim("Byt med: viska mikrofon <nummer>"));
  return 0;
}

/** `viska renskriv [mapp]`: KB-Whisper large over a saved meeting (the newest one by default). */
export async function redo(folder?: string): Promise<number> {
  const config = loadConfig();
  const newest = areasOf(config)
    .map((a) => latestMeeting(a.meetings, (d) => (existsSync(d) ? readdirSync(d) : [])))
    .filter((d): d is string => !!d)
    .sort((x, y) => basename(x).localeCompare(basename(y)))
    .at(-1);
  const dir = folder ?? newest;
  const cli = find("whisper-cli");
  const large = modelPath("large");
  if (!dir || !existsSync(dir)) {
    say("Hittar inget möte att renskriva.");
    return 1;
  }
  if (!cli || !existsSync(large)) {
    say("KB-Whisper large eller whisper.cpp saknas: viska installera --large");
    return 1;
  }
  say(dim(`Renskriver ${tilde(dir)}…`));
  const file = await cleanPass(dir, cli, large, config.vocabulary, (p) =>
    process.stdout.write(`\r  ${dim(`${Math.floor(p)} %`)}\x1b[K`),
  );
  process.stdout.write("\r\x1b[K");
  say(`${paint("✓", COLORS.ok)} Transkript: ${tilde(file)}`);
  return 0;
}
