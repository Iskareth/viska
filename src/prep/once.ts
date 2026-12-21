// One `claude -p` run on the user's subscription: the prompt on stdin, the answer as JSON on stdout. For the work
// before a meeting (summaries, the brief), where a turn takes a minute and nobody waits on it mid-call.

import { spawn } from "node:child_process";
import { personalise } from "../user.js";

export type Once = { result: string; denied: string[] };

/** Tools that were refused during the run, by name, from Claude Code's permission_denials. */
const deniedTools = (v: unknown): string[] =>
  Array.isArray(v)
    ? [...new Set(v.map((d) => (typeof d === "string" ? d : String((d as { tool_name?: unknown })?.tool_name ?? ""))).filter(Boolean))]
    : [];

export function claudeOnce(
  bin: string,
  args: string[],
  input: string,
  cwd: string,
  timeoutMs = 300_000,
  { claudeMd = false } = {},
): Promise<Once> {
  return new Promise((resolve, reject) => {
    // No auto memory, and no CLAUDE.md files unless asked for (a prototype reads the repo's own rules): the prompt
    // is the whole context.
    const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" };
    if (!claudeMd) env.CLAUDE_CODE_DISABLE_CLAUDE_MDS = "1";
    const child = spawn(bin, ["-p", "--output-format", "json", "--no-session-persistence", ...args], {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`claude svarade inte på ${Math.round(timeoutMs / 60_000)} minuter`));
    }, timeoutMs);
    child.stdout.on("data", (b: Buffer) => {
      out += b;
    });
    child.stderr.on("data", (b: Buffer) => {
      err += b;
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const last = out.trim().split("\n").at(-1) ?? "";
      let msg: { is_error?: boolean; result?: string; subtype?: string; permission_denials?: unknown };
      try {
        msg = JSON.parse(last);
      } catch {
        return reject(new Error(err.trim().split("\n").at(-1) || `claude slutade (${code}) utan svar`));
      }
      if (msg.is_error || typeof msg.result !== "string" || !msg.result.trim())
        return reject(new Error(msg.result || msg.subtype || "fel från claude"));
      resolve({ result: msg.result.trim(), denied: deniedTools(msg.permission_denials) });
    });
    child.stdin.end(personalise(input));
  });
}
