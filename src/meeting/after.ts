// After the meeting: the clean pass over a saved meeting folder. KB-Whisper large goes through du.wav and
// kund.wav, and transkript.md is written again from what it heard. Also what `viska renskriv` runs.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { transcribeFile } from "../transcribe/final.js";
import { type MeetingInfo, saveTranscript } from "./session.js";
import { merge, type Speaker } from "./transcript.js";

export async function cleanPass(
  dir: string,
  cli: string,
  model: string,
  prompt: string,
  onProgress: (pct: number) => void,
): Promise<string> {
  const info: MeetingInfo = existsSync(join(dir, "möte.json"))
    ? (JSON.parse(readFileSync(join(dir, "möte.json"), "utf8")) as MeetingInfo)
    : { title: `Möte ${dir.split("/").at(-1)}`, length: 0, marks: [] };
  const tracks: [Speaker, string][] = [
    ["Du", join(dir, "du.wav")],
    ["Kund", join(dir, "kund.wav")],
  ];
  // An imported meeting has only its text: never write over it with nothing.
  if (!tracks.some(([, wav]) => existsSync(wav))) throw new Error("ingen inspelning i mappen (importerat möte?)");
  const lines = [];
  for (const [i, [who, wav]] of tracks.entries()) {
    if (!existsSync(wav)) continue;
    lines.push(...(await transcribeFile(cli, model, wav, who, prompt, (p) => onProgress((i * 100 + p) / tracks.length))));
  }
  saveTranscript(dir, info, merge(lines), "Renskrivet efter mötet med KB-Whisper large");
  return join(dir, "transkript.md");
}

/** The newest meeting folder, for `viska renskriv` without a folder. */
export function latestMeeting(meetingsDir: string, list: (d: string) => string[]): string | null {
  const names = list(meetingsDir)
    .filter((n) => /^\d{4}-\d{2}-\d{2} \d{4}(-\d+)?$/.test(n) && existsSync(join(meetingsDir, n, "du.wav")))
    .sort();
  const last = names.at(-1);
  return last ? join(meetingsDir, last) : null;
}
