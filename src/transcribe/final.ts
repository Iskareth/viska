// The clean pass after the meeting: KB-Whisper large over each whole track, with timestamps, then both tracks
// merged into one conversation. Slower than live, but it hears each sentence in context and gets more right.

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import type { Line, Speaker } from "../meeting/transcript.js";
import { clean } from "../meeting/transcript.js";

type CliJson = { transcription?: { offsets?: { from: number; to: number }; text?: string }[] };

/** whisper-cli's JSON as transcript lines (its offsets are in milliseconds). */
export function parseCliJson(json: string, who: Speaker): Line[] {
  const data = JSON.parse(json) as CliJson;
  return (data.transcription ?? []).flatMap((seg) => {
    const text = clean(seg.text ?? "");
    if (!text || !seg.offsets) return [];
    return [{ who, start: seg.offsets.from / 1000, end: seg.offsets.to / 1000, text }];
  });
}

/** Runs whisper-cli on one track and returns its lines. onProgress gets 0–100. */
export function transcribeFile(
  cli: string,
  model: string,
  wav: string,
  who: Speaker,
  prompt: string,
  onProgress: (pct: number) => void,
): Promise<Line[]> {
  const out = wav.replace(/\.wav$/, "");
  // Segments of at most ~160 characters, cut between words, so the two sides of a conversation interleave.
  const args = ["-m", model, "-f", wav, "-l", "sv", "-oj", "-of", out, "-pp", "-ml", "160", "-sow"];
  if (prompt) args.push("--prompt", prompt);
  return new Promise((resolve, reject) => {
    const child = spawn(cli, args, { stdio: ["ignore", "ignore", "pipe"] });
    let tail = "";
    child.stderr?.on("data", (b: Buffer) => {
      const s = b.toString();
      tail = (tail + s).slice(-2000);
      for (const m of s.matchAll(/progress\s*=\s*(\d+)%/g)) onProgress(Number(m[1]));
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code !== 0 || !existsSync(`${out}.json`)) return reject(new Error(`whisper-cli slutade (${code}): ${tail.trim().split("\n").at(-1)}`));
      resolve(parseCliJson(readFileSync(`${out}.json`, "utf8"), who));
    });
  });
}
