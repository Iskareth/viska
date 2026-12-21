// Whose meetings these are: the name the prompts use ("You are helping {{användare}}…", signed "{{förnamn}}"). From
// `name` in ~/.viska/config.json, else VISKA_NAME, else the Mac account's full name (id -F), else the user name.
// Prompts and files written for Claude carry the two placeholders; personalise() fills them in on the way out
// (prep/once.ts, cards/claude.ts, after/handover.ts), so nothing in the repo is tied to one person.

import { execFileSync } from "node:child_process";
import { userInfo } from "node:os";
import { loadConfig } from "./config.js";

export type User = { användare: string; förnamn: string };

let cached: User | null = null;

const split = (full: string): User => ({ användare: full, förnamn: full.split(/\s+/)[0] || full });

function macName(): string | null {
  if (process.platform !== "darwin") return null;
  try {
    return execFileSync("id", ["-F"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
}

/** The name, and where it came from: the setting, VISKA_NAME, the Mac account or the user name. */
export function userName(): { name: string; from: "inställning" | "VISKA_NAME" | "Mac-kontot" | "användarnamn" } {
  const set = loadConfig().name?.trim();
  if (set) return { name: set, from: "inställning" };
  const env = process.env.VISKA_NAME?.trim();
  if (env) return { name: env, from: "VISKA_NAME" };
  const mac = macName();
  if (mac) return { name: mac, from: "Mac-kontot" };
  return { name: userInfo().username, from: "användarnamn" };
}

export function user(): User {
  cached ??= split(userName().name);
  return cached;
}

/** For tests, and after the name is changed. */
export function resetUser() {
  cached = null;
}

/** Fills in {{användare}} and {{förnamn}}. */
export function personalise(text: string, u: User = user()): string {
  return text.replaceAll("{{användare}}", u.användare).replaceAll("{{förnamn}}", u.förnamn);
}
