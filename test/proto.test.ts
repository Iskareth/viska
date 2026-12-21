import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { findAppRepo, Prototype, protoPermissions, slugify } from "../src/proto/prototype.js";
import { renderLive } from "../src/ui/live.js";

const FAKE = fileURLToPath(new URL("./fake-claude.mjs", import.meta.url));
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });

/** A tiny stand-in for the app repo: a git repo with the prototype kit on main. */
function appRepo(withKit = true) {
  const root = mkdtempSync(join(tmpdir(), "viska-proto-"));
  const repo = join(root, "app");
  mkdirSync(join(repo, "src", "web", "proto"), { recursive: true });
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "app" }));
  if (withKit) writeFileSync(join(repo, "src", "web", "proto", "kit.tsx"), "export const kit = 1;\n");
  else writeFileSync(join(repo, "README.md"), "no kit\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  return { root, repo };
}

/** A dev server stand-in: answers 200 on the port it is given. */
const serve = (port: number) => [
  process.execPath,
  "-e",
  `require("http").createServer((q, s) => s.end("ok")).listen(${port}, "127.0.0.1")`,
];

test("slugify: short, ascii, readable", () => {
  assert.equal(slugify("Offertlista med bilder!"), "offertlista-med-bilder");
  assert.equal(slugify("Bilavgift per område, för små jobb och stora jobb"), "bilavgift-per-omrade-for-sma");
  assert.equal(slugify("   "), "prototyp");
});

test("findAppRepo: the setting, or ~/app, but only a repo with the kit", () => {
  const w = appRepo();
  assert.equal(findAppRepo(w.repo, "/nowhere"), w.repo);
  assert.equal(findAppRepo(undefined, w.root), w.repo, "found as ~/app");
  assert.equal(findAppRepo(join(w.root, "nope"), "/nowhere"), null);
});

test("the prototype's Claude may read the worktree and write only src/web/proto", () => {
  const p = protoPermissions("/Users/isak/Viska/prototyper/x");
  assert.deepEqual(p.allow, [
    "Read(//Users/isak/Viska/prototyper/x/**)",
    "Edit(//Users/isak/Viska/prototyper/x/src/web/proto/**)",
    "Bash(pnpm exec biome check --write src/web/proto)",
    "Bash(pnpm exec tsc --noEmit)",
  ]);
  assert.ok(p.deny.includes("WebFetch") && p.deny.includes("Bash(git push:*)"));
});

test("a prototype: worktree on its own branch from main, Claude writes the page, the page is served", async () => {
  const w = appRepo();
  const logs: string[] = [];
  const p = new Prototype(
    { idea: "Offertlista med bilder", clientSlug: "exempel-el", clientText: "# Exempel El", conversation: "Kund: Kan bilden följa med?" },
    { repo: w.repo, base: "main", root: join(w.root, "prototyper"), claude: FAKE, model: "sonnet", install: ["true"], serve, log: (l) => logs.push(l) },
  );
  await p.build();
  after(() => p.stop());
  assert.equal(p.state, "klar", `${p.message}\n${logs.join("\n")}`);
  assert.match(p.url ?? "", /^http:\/\/localhost:\d+\/proto\/offertlista-med-bilder$/);
  assert.match(p.branch, /^proto\/exempel-el\/\d{4}-\d{2}-\d{2}-offertlista-med-bilder$/);
  assert.ok(existsSync(join(p.dir, "src", "web", "proto", "offertlista-med-bilder.tsx")));
  assert.match(git(p.dir, "branch", "--show-current"), new RegExp(p.branch));
  assert.equal(git(w.repo, "branch", "--show-current").trim(), "main", "the repo itself is untouched");
  assert.ok(!existsSync(join(w.repo, "src", "web", "proto", "offertlista-med-bilder.tsx")));
  assert.equal(p.message, "Sidan visar tre påhittade offerter med belopp.");
  p.stop();

  const again = new Prototype(
    { idea: "Offertlista med bilder", clientSlug: "exempel-el", clientText: "", conversation: "" },
    { repo: w.repo, base: "main", root: join(w.root, "prototyper"), claude: FAKE, model: "sonnet", install: ["true"], serve },
  );
  assert.equal(again.slug, "offertlista-med-bilder-2", "the same idea twice gets its own folder and branch");
});

test("a prototype stops with a reason when the kit isn't on main yet, or Claude fails", async () => {
  const bare = appRepo(false);
  const p = new Prototype(
    { idea: "X", clientSlug: null, clientText: "", conversation: "" },
    { repo: bare.repo, base: "main", root: join(bare.root, "prototyper"), claude: FAKE, model: "sonnet", install: ["true"], serve },
  );
  await p.build();
  assert.equal(p.state, "fel");
  assert.match(p.message, /prototypkitet finns inte på main/);

  const w = appRepo();
  process.env.FAKE_CLAUDE_ERROR = "Not logged in";
  const q = new Prototype(
    { idea: "Y", clientSlug: null, clientText: "", conversation: "" },
    { repo: w.repo, base: "main", root: join(w.root, "prototyper"), claude: FAKE, model: "sonnet", install: ["true"], serve },
  );
  await q.build();
  delete process.env.FAKE_CLAUDE_ERROR;
  assert.equal(q.state, "fel");
  assert.match(q.message, /Not logged in/);
  assert.match(q.branch, /^proto\/utan-kund\//);
});

test("the live view: the prototype's line above the cards, and the input after p", () => {
  const plain = (rows: string[]) => rows.map((r) => r.replace(/\x1b\[[0-9;]*m/g, ""));
  const base = { elapsed: 600, levels: { Du: 0, Kund: 0 }, lines: [], waiting: 0, problems: [], notice: null, cards: { shown: [], why: false } };
  const building = plain(renderLive({ ...base, proto: { state: "bygger", text: "Offertlista med bilder", url: null, seconds: 75 } }, 64, 14));
  assert.match(building[2] ?? "", /PROTOTYP\]?\s+Bygger: Offertlista med bilder\s+1:15$/);
  const done = plain(renderLive({ ...base, proto: { state: "klar", text: "Sidan visar…", url: "http://localhost:5199/proto/offertlista", seconds: 200 } }, 64, 14));
  assert.match(done[2] ?? "", /PROTOTYP\]?\s+localhost:5199\/proto\/offertlista$/);
  const typing = plain(renderLive({ ...base, input: "bild i offerten" }, 64, 14));
  assert.match(typing.at(-1) ?? "", /Prototyp av: bild i offerten▏\s+↵ bygg · esc avbryt/);
  const empty = plain(renderLive({ ...base, input: "" }, 64, 14));
  assert.match(empty.at(-1) ?? "", /↵ det ni pratar om nu/);
  const narrow = plain(renderLive(base, 40, 14));
  assert.ok((narrow.at(-1) ?? "").length <= 40, "the keys that fit, never a wrapped footer");
  assert.match(narrow.at(-1) ?? "", /q avsluta/);
  assert.ok(readFileSync(FAKE, "utf8").length > 0);
});

test("stopping a prototype stops its server and everything the server started", async () => {
  const w = appRepo();
  // A server that starts a child of its own, like pnpm starting vite.
  const nested = (port: number) => [
    process.execPath,
    "-e",
    `require("child_process").spawn(process.execPath, ["-e", 'require("http").createServer((q, s) => s.end("ok")).listen(${port}, "127.0.0.1")'], { stdio: "inherit" }); setInterval(() => {}, 1000);`,
  ];
  const p = new Prototype(
    { idea: "Z", clientSlug: null, clientText: "", conversation: "" },
    { repo: w.repo, base: "main", root: join(w.root, "prototyper"), claude: FAKE, model: "sonnet", install: ["true"], serve: nested },
  );
  await p.build();
  assert.equal(p.state, "klar", p.message);
  const url = p.url as string;
  assert.equal((await fetch(url)).status, 200);
  p.stop();
  await new Promise((r) => setTimeout(r, 500));
  await assert.rejects(fetch(url), "nothing answers after stop");
});
