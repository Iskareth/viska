// One Claude Code process for the whole meeting, on the user's own subscription: `claude -p` reading and writing
// stream-json, so it stays warm and remembers the conversation and the cards it already gave. No tools, no MCP
// servers, no CLAUDE.md, nothing saved as a session; the system prompt is Viska's own (context/kort.md filled in).
// Not --bare: that mode skips the keychain, so it would need an API key instead of the subscription.
// The prep chat before a meeting (src/prep/chat.ts) uses the same process with the brief's read-only tools.

/** No tools at all and no MCP servers: the cards. */
export const NO_TOOLS = ["--tools", "", "--strict-mcp-config", "--disallowedTools", "mcp__*"];

import { type ChildProcess, spawn } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { personalise } from "../user.js";

export interface Asker {
  ask(text: string): Promise<string>;
  stop(): Promise<void>;
}

export class ClaudeSession implements Asker {
  private child: ChildProcess | null = null;
  private buffer = "";
  private waiting: { resolve: (s: string) => void; reject: (e: Error) => void } | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private dead: Error | null = null;

  constructor(
    private bin: string,
    private opts: {
      model: string;
      promptFile: string;
      cwd: string;
      log: string;
      /** What Claude may use; no tools unless given. */
      tools?: string[];
      /** "low" for the cards; Claude Code's own default when null. */
      effort?: string | null;
    },
  ) {}

  start() {
    // Viska writes the system prompt with {{användare}} and {{förnamn}} in it; the name goes in here.
    writeFileSync(this.opts.promptFile, personalise(readFileSync(this.opts.promptFile, "utf8")));
    const args = [
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--model",
      this.opts.model,
      ...(this.opts.effort === null ? [] : ["--effort", this.opts.effort ?? "low"]),
      "--system-prompt-file",
      this.opts.promptFile,
      "--disable-slash-commands",
      "--no-session-persistence",
      // Last, since --allowedTools and --disallowedTools take every value after them.
      ...(this.opts.tools ?? NO_TOOLS),
    ];
    // No CLAUDE.md files or auto memory either: the cards know this meeting and nothing else.
    const env = { ...process.env, CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" };
    this.child = spawn(this.bin, args, { cwd: this.opts.cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    this.child.stdout?.on("data", (b: Buffer) => this.read(b.toString()));
    this.child.stderr?.on("data", (b: Buffer) => appendFileSync(this.opts.log, b));
    this.child.on("error", (e) => this.fail(e));
    this.child.on("exit", (code) => this.fail(new Error(`claude slutade (${code})`)));
  }

  private fail(e: Error) {
    this.dead ??= e;
    this.waiting?.reject(e);
    this.waiting = null;
  }

  private read(chunk: string) {
    this.buffer += chunk;
    let nl = this.buffer.indexOf("\n");
    while (nl >= 0) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      nl = this.buffer.indexOf("\n");
      if (!line) continue;
      let msg: { type?: string; is_error?: boolean; result?: string; subtype?: string };
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.type !== "result" || !this.waiting) continue;
      const w = this.waiting;
      this.waiting = null;
      if (msg.is_error) w.reject(new Error(msg.result || msg.subtype || "fel från claude"));
      else w.resolve(msg.result ?? "");
    }
  }

  /** One turn: the text as a user message, Claude's reply when the turn is done. One at a time. */
  ask(text: string): Promise<string> {
    const job = this.queue.then(
      () =>
        new Promise<string>((resolve, reject) => {
          if (this.dead || !this.child?.stdin) return reject(this.dead ?? new Error("claude är inte startad"));
          this.waiting = { resolve, reject };
          const msg = { type: "user", message: { role: "user", content: [{ type: "text", text: personalise(text) }] } };
          this.child.stdin.write(`${JSON.stringify(msg)}\n`);
        }),
    );
    this.queue = job.catch(() => {});
    return job;
  }

  async stop() {
    const child = this.child;
    if (!child || child.exitCode !== null) return;
    const exited = new Promise<void>((r) => child.on("exit", () => r()));
    child.stdin?.end();
    const timer = setTimeout(() => child.kill("SIGTERM"), 3000);
    await exited;
    clearTimeout(timer);
  }
}
