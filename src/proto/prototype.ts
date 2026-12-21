// A prototype during a call: the user presses p, says in a few words what to show (or nothing: what you're talking
// about now), and Viska builds it in the app it demos while the call goes on:
//   1. a git worktree of the app repo from the latest main, on its own branch proto/<kund>/<namn>, in
//      ~/Viska/kunder/prototyper/ (never pushed, thrown away or kept afterwards)
//   2. its packages from the pnpm store, offline
//   3. Claude Code, unattended, allowed to read the worktree and to write only src/web/proto/, and to run two
//      checks (biome and tsc); nothing else, no network, no MCP servers (context/prototyp.md)
//   4. the web app's dev server on a free port: http://localhost:<port>/proto/<namn>
// The only unattended Claude in Viska that writes anything, and only inside a throwaway worktree.

import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { fill } from "../cards/context.js";
import { claudeOnce } from "../prep/once.js";

export type ProtoState = "förbereder" | "bygger" | "startar" | "klar" | "fel";

export type ProtoOptions = {
  /** The app repo on this Mac. */
  repo: string;
  /** What to branch from: the latest main by default. */
  base: string;
  /** Where the worktrees go: ~/Viska/kunder/prototyper. */
  root: string;
  claude: string;
  model: string;
  /** For tests: the install step and the dev server, instead of pnpm. */
  install?: string[];
  serve?: (port: number) => string[];
  log?: (line: string) => void;
};

export type ProtoInput = { idea: string; clientSlug: string | null; clientText: string; conversation: string };

/** "Offertlista med bilder!" → "offertlista-med-bilder". */
export function slugify(text: string): string {
  const s = text
    .toLowerCase()
    .replace(/å|ä/g, "a")
    .replace(/ö/g, "o")
    .replace(/é/g, "e")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .split("-")
    .slice(0, 5)
    .join("-");
  return s || "prototyp";
}

/** Runs a command to the end; rejects with the last line of its output if it fails. */
export function run(cmd: string[], cwd: string, timeoutMs = 180_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const [bin, ...args] = cmd;
    const child = spawn(bin as string, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (b: Buffer) => {
      out += b;
    });
    child.stderr.on("data", (b: Buffer) => {
      out += b;
    });
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(out.trim().split("\n").at(-1) || `${bin} slutade (${code})`));
    });
  });
}

export const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const srv = createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => resolve(typeof addr === "object" && addr ? addr.port : 5199));
    });
  });

async function waitFor(url: string, ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const r = await fetch(url);
      if (r.status < 500) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("visningen startade inte");
}

/** The tools the prototype's Claude may use, by name, anchored at the worktree. */
export function protoPermissions(dir: string): { tools: string; allow: string[]; deny: string[] } {
  const abs = `/${dir}`; // "//abs/path" in a rule is an absolute path
  return {
    tools: "Read,Glob,Grep,Edit,Write,Bash",
    allow: [
      `Read(${abs}/**)`,
      `Edit(${abs}/src/web/proto/**)`,
      "Bash(pnpm exec biome check --write src/web/proto)",
      "Bash(pnpm exec tsc --noEmit)",
    ],
    deny: ["WebFetch", "WebSearch", "Bash(git push:*)", "Bash(curl:*)", "Bash(rm:*)", `Edit(${abs}/src/server/**)`, `Edit(${abs}/.git/**)`],
  };
}

export class Prototype {
  state: ProtoState = "förbereder";
  message = "";
  url: string | null = null;
  readonly slug: string;
  readonly branch: string;
  readonly dir: string;
  readonly startedAt = Date.now();
  private server: ChildProcess | null = null;

  constructor(
    private input: ProtoInput,
    private o: ProtoOptions,
  ) {
    const stamp = new Date().toLocaleDateString("sv-SE");
    let slug = slugify(input.idea || "det ni pratar om");
    let dir = join(o.root, `${stamp}-${slug}`);
    for (let n = 2; existsSync(dir); n++) {
      slug = `${slugify(input.idea || "det ni pratar om")}-${n}`;
      dir = join(o.root, `${stamp}-${slug}`);
    }
    this.slug = slug;
    this.dir = dir;
    this.branch = `proto/${input.clientSlug ?? "utan-kund"}/${stamp}-${slug}`;
  }

  private step(state: ProtoState, message: string) {
    this.state = state;
    this.message = message;
    this.o.log?.(`${state}: ${message}`);
  }

  /** The whole build. Never throws: a failure ends in state "fel" with the reason. */
  async build(): Promise<void> {
    try {
      const git = (...args: string[]) => run(["git", "-C", this.o.repo, ...args], this.o.repo, 60_000);
      this.step("förbereder", "hämtar senaste main");
      await git("fetch", "--quiet", "origin", "main").catch(() => this.o.log?.("fetch misslyckades, kör på lokal kopia"));
      await git("cat-file", "-e", `${this.o.base}:src/web/proto/kit.tsx`).catch(() => {
        throw new Error(`prototypkitet finns inte på ${this.o.base} än`);
      });
      mkdirSync(this.o.root, { recursive: true });
      await git("worktree", "add", "--quiet", "-b", this.branch, this.dir, this.o.base);
      this.step("förbereder", "installerar paket");
      const install = this.o.install ?? ["pnpm", "install", "--offline", "--frozen-lockfile", "--silent"];
      await run(install, this.dir, 240_000).catch(async () => {
        if (this.o.install) throw new Error("installationen misslyckades");
        await run(["pnpm", "install", "--frozen-lockfile", "--silent"], this.dir, 300_000);
      });

      this.step("bygger", this.input.idea || "det ni pratar om");
      const p = protoPermissions(this.dir);
      const prompt = fill("prototyp.md", {
        idé: this.input.idea || "det kunden och {{förnamn}} pratar om just nu (se samtalet nedan)",
        namn: this.slug,
        kund: this.input.clientText,
        samtal: this.input.conversation || "(inget sagt än)",
      });
      const args = [
        "--model",
        this.o.model,
        "--tools",
        p.tools,
        "--strict-mcp-config",
        "--permission-mode",
        "dontAsk",
        "--allowedTools",
        ...p.allow,
        "--disallowedTools",
        ...p.deny,
      ];
      const { result } = await claudeOnce(this.o.claude, args, prompt, this.dir, 600_000, { claudeMd: true });
      const file = join(this.dir, "src", "web", "proto", `${this.slug}.tsx`);
      if (!existsSync(file)) throw new Error("Claude skrev ingen sida");
      const summary = result.split("\n")[0]?.trim() || readFileSync(file, "utf8").match(/title = "([^"]+)"/)?.[1] || this.slug;

      this.step("startar", "startar visningen");
      const port = await freePort();
      const vite = join(this.dir, "node_modules", ".bin", "vite");
      const serve = this.o.serve?.(port) ?? (existsSync(vite) ? [vite] : ["pnpm", "exec", "vite"]).concat(["--port", String(port), "--strictPort"]);
      // Its own process group, so stopping it stops everything it started; and stopped if Viska exits first.
      this.server = spawn(serve[0] as string, serve.slice(1), { cwd: this.dir, stdio: "ignore", detached: true });
      process.once("exit", this.stopOnExit);
      const url = `http://localhost:${port}/proto/${this.slug}`;
      await waitFor(url, 30_000);
      this.url = url;
      this.step("klar", summary);
    } catch (e) {
      this.step("fel", (e as Error).message);
      this.stop();
    }
  }

  private stopOnExit = () => this.stop();

  /** Stops the dev server and whatever it started; the worktree and its branch stay. */
  stop() {
    const pid = this.server?.pid;
    if (pid) {
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        this.server?.kill("SIGTERM");
      }
    }
    this.server = null;
    process.off("exit", this.stopOnExit);
  }

  /** For möte.json and the handover. */
  get record() {
    return { idea: this.input.idea, slug: this.slug, branch: this.branch, dir: this.dir, state: this.state, message: this.message };
  }
}

/** The app repo prototypes are built in: the setting, or ~/app, if it is a git repo with the prototype kit. */
export function findAppRepo(setting: string | undefined, home: string): string | null {
  const candidates = [setting, join(home, "app")].filter(Boolean) as string[];
  return candidates.find((dir) => existsSync(join(dir, ".git")) && existsSync(join(dir, "src", "web", "proto", "kit.tsx"))) ?? null;
}
