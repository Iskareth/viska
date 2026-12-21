// `viska installera [--large]`: gets what's missing, after asking once.
//   ffmpeg and whisper.cpp    with Homebrew
//   audiotee                  built from source (github.com/makeusabrew/audiotee, MIT) with Swift, into ~/.viska/bin
//   KB-Whisper small (large)  downloaded from KBLab on Hugging Face into ~/.viska/models

import { spawnSync } from "node:child_process";
import { copyFileSync, createWriteStream, existsSync, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { MODELS, type ModelName, modelPath, PATHS } from "../config.js";
import { find, macVersion } from "../tools.js";
import { COLORS, dim, paint, tilde, waitKey } from "../ui/term.js";

const say = (line = "") => console.log(`  ${line}`);
const run = (cmd: string, args: string[], cwd?: string) => spawnSync(cmd, args, { stdio: "inherit", cwd }).status === 0;
const has = (cmd: string) => spawnSync("sh", ["-c", `command -v ${cmd}`], { stdio: "ignore" }).status === 0;

async function download(name: ModelName) {
  const m = MODELS[name];
  const to = modelPath(name);
  mkdirSync(PATHS.models, { recursive: true });
  const res = await fetch(m.url);
  if (!res.ok || !res.body) throw new Error(`${m.url} svarade ${res.status}`);
  const total = Number(res.headers.get("content-length") ?? 0);
  let got = 0;
  let shown = -1;
  const body = Readable.fromWeb(res.body as import("node:stream/web").ReadableStream);
  body.on("data", (c: Buffer) => {
    got += c.length;
    const pct = total ? Math.floor((got / total) * 100) : -1;
    if (pct !== shown) process.stdout.write(`\r  ${dim(`KB-Whisper ${name}: ${pct >= 0 ? `${pct} %` : `${(got / 1e6).toFixed(0)} MB`}`)}\x1b[K`);
    shown = pct;
  });
  await pipeline(body, createWriteStream(`${to}.part`));
  renameSync(`${to}.part`, to);
  process.stdout.write("\r\x1b[K");
}

export async function install(args: string[]): Promise<number> {
  const mac = macVersion();
  if (!mac) {
    say("viska installera körs på macOS.");
    return 1;
  }
  const want: ModelName[] = args.includes("--large") ? ["small", "large"] : ["small"];
  const brewPkgs = [!find("ffmpeg") && "ffmpeg", !(find("whisper-server") && find("whisper-cli")) && "whisper-cpp"].filter(Boolean) as string[];
  const needAudiotee = !find("audiotee");
  const models = want.filter((m) => !existsSync(modelPath(m)));

  if (!brewPkgs.length && !needAudiotee && !models.length) {
    say(`${paint("✓", COLORS.ok)} Allt finns redan. viska kolla visar detaljerna.`);
    return 0;
  }
  say("Det här görs:");
  if (brewPkgs.length) say(`· brew install ${brewPkgs.join(" ")}`);
  if (needAudiotee) say(`· audiotee byggs från källkoden till ${tilde(PATHS.bin)} (kräver Swift)`);
  for (const m of models) say(`· KB-Whisper ${m} laddas ner till ${tilde(PATHS.models)} (${MODELS[m].about})`);
  say(`${paint("↵", COLORS.ok)} kör   ${dim("q")} avbryt`);
  if ((await waitKey(["enter", "q"])) !== "enter") return 1;

  if (brewPkgs.length) {
    if (!has("brew")) {
      say(paint("✗ Homebrew saknas. Installera det från brew.sh och kör viska installera igen.", COLORS.warn));
      return 1;
    }
    if (!run("brew", ["install", ...brewPkgs])) return 1;
  }

  if (needAudiotee) {
    if (!has("swift")) {
      say(paint("✗ Swift saknas. Kör xcode-select --install, vänta tills det är klart och kör viska installera igen.", COLORS.warn));
      return 1;
    }
    const src = join(PATHS.src, "audiotee");
    mkdirSync(PATHS.src, { recursive: true });
    const fetched = existsSync(src)
      ? run("git", ["pull", "--ff-only"], src)
      : run("git", ["clone", "--depth", "1", "https://github.com/makeusabrew/audiotee.git", src]);
    if (!fetched || !run("swift", ["build", "-c", "release"], src)) return 1;
    mkdirSync(PATHS.bin, { recursive: true });
    copyFileSync(join(src, ".build", "release", "audiotee"), join(PATHS.bin, "audiotee"));
    spawnSync("chmod", ["+x", join(PATHS.bin, "audiotee")]);
    say(`${paint("✓", COLORS.ok)} audiotee`);
  }

  for (const m of models) {
    try {
      await download(m);
      say(`${paint("✓", COLORS.ok)} KB-Whisper ${m}`);
    } catch (e) {
      say(paint(`✗ KB-Whisper ${m}: ${(e as Error).message}`, COLORS.warn));
      return 1;
    }
  }
  say();
  say(dim("Första gången du spelar in frågar macOS om terminalen får använda mikrofonen och spela in datorns ljud. Svara ja på båda."));
  return 0;
}
