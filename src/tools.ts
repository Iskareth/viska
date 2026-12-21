// The programs Viska leans on, and where to find them:
//   audiotee        the computer's sound, through Core Audio taps (macOS 14.2+), built from source into ~/.viska/bin
//   ffmpeg          the microphone
//   whisper-server  live transcription, with the model loaded once (Homebrew: whisper-cpp)
//   whisper-cli     the clean pass after the meeting (same package)
//   claude          Claude Code, on the user's subscription: cards, prep, follow-up, prototypes
//   pnpm            for prototypes in the app repo

import { execFileSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { PATHS } from "./config.js";

export type Tool = "audiotee" | "ffmpeg" | "whisper-server" | "whisper-cli" | "claude" | "pnpm";

/** Full path to a program: an override (VISKA_AUDIOTEE…), ~/.viska/bin, then PATH. Null when it isn't there. */
export function find(tool: Tool): string | null {
  const override = process.env[`VISKA_${tool.toUpperCase().replace("-", "_")}`];
  const dirs = [
    PATHS.bin,
    ...(process.env.PATH ?? "").split(delimiter),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    join(homedir(), ".local", "bin"), // Claude Code's own installer
    join(homedir(), ".claude", "local"),
  ];
  for (const p of override ? [override] : dirs.map((d) => join(d, tool))) {
    try {
      accessSync(p, constants.X_OK);
      return p;
    } catch {}
  }
  return null;
}

/** macOS's version as numbers, or null elsewhere. */
export function macVersion(): number[] | null {
  if (process.platform !== "darwin") return null;
  try {
    return execFileSync("sw_vers", ["-productVersion"], { encoding: "utf8" }).trim().split(".").map(Number);
  } catch {
    return null;
  }
}

export const atLeast = (v: number[], min: number[]) => {
  for (let i = 0; i < min.length; i++) {
    if ((v[i] ?? 0) !== (min[i] ?? 0)) return (v[i] ?? 0) > (min[i] ?? 0);
  }
  return true;
};

export type Mic = { index: string; name: string };

/** The audio inputs ffmpeg sees on this Mac, as "[0] MacBook Pro-mikrofon". */
export function listMics(ffmpeg: string): Mic[] {
  let out = "";
  try {
    execFileSync(ffmpeg, ["-hide_banner", "-f", "avfoundation", "-list_devices", "true", "-i", ""], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (e) {
    out = String((e as { stderr?: string }).stderr ?? ""); // ffmpeg lists the devices, then fails: no input
  }
  return parseMics(out);
}

export function parseMics(stderr: string): Mic[] {
  const lines = stderr.split("\n");
  const from = lines.findIndex((l) => /AVFoundation audio devices/i.test(l));
  if (from < 0) return [];
  return lines
    .slice(from + 1)
    .map((l) => l.match(/\]\s*\[(\d+)\]\s*(.+)$/))
    .filter((m): m is RegExpMatchArray => !!m)
    .map((m) => ({ index: m[1] as string, name: (m[2] as string).trim() }));
}
