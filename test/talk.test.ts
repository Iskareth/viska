// Talking instead of typing (tab on any text line), and the prep chat that ends in ↵ to record.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { listClients } from "../src/cards/context.js";
import { meetingsWith } from "../src/cards/history.js";
import { chatPrompt, chatSession, chatText, forCards, prepChat } from "../src/prep/chat.js";
import { Dictation, type DictationParts, type Dictator, dictationModel, type Listener } from "../src/start/dictate.js";
import { applyKeys, type LineIO, lineView, readLine } from "../src/start/input.js";
import { canPrepare } from "../src/start/start.js";
import { Transcriber } from "../src/transcribe/server.js";
import { renderMarkdown } from "../src/ui/markdown.js";
import { testAreas } from "./helpers.js";

const FAKE_CLAUDE = fileURLToPath(new URL("./fake-claude.mjs", import.meta.url));
const FAKE_WHISPER = fileURLToPath(new URL("./fake-whisper-server.mjs", import.meta.url));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const strip = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

/** Keys for one text line after another: each readLine gets the next entry, its chunks a little apart. */
function scripted(lines: (string | string[])[], gap = 40): { io: LineIO; out: () => string } {
  let next = 0;
  const written: string[] = [];
  return {
    out: () => strip(written.join("")),
    io: {
      cols: () => 80,
      write: (s) => written.push(s),
      onKeys: (on) => {
        const item = lines[next++] ?? "\x1b";
        let stopped = false;
        void (async () => {
          for (const chunk of Array.isArray(item) ? item : [item]) {
            await wait(gap);
            if (stopped) return;
            on(chunk);
          }
        })();
        return () => {
          stopped = true;
        };
      },
    },
  };
}

/** A stand-in for dictation: "hears" the given text once stopped. */
function fakeDictator(heard: string, missing: string | null = null): Dictator & { listens: number } {
  const d = {
    listens: 0,
    missing: () => missing,
    listen: (): Listener => {
      d.listens++;
      let on = true;
      return {
        started: () => true,
        seconds: () => 2,
        level: () => 0.2,
        problem: () => null,
        stop: async () => {
          on = false;
          await wait(5);
          return heard;
        },
        cancel: async () => {
          on = false;
        },
      };
    },
    close: async () => {},
  };
  return d;
}

/** PCM that sounds like something: a tone, `seconds` long. */
const tone = (seconds: number) => {
  const n = Math.round(16_000 * seconds);
  const b = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / 8) * 8000), i * 2);
  return b;
};

test("tab means talk; a tab inside pasted text is a space", () => {
  assert.equal(applyKeys("hej", "\t").talk, true);
  assert.equal(applyKeys("hej", "\t").text, "hej");
  assert.equal(applyKeys("", "a\tb").text, "a b");
  assert.equal(applyKeys("", "a\tb").talk, false);
});

test("the line while talking: starting, listening with time and level, writing out", () => {
  assert.match(strip(lineView("› ", { mode: "listen", text: "", seconds: 0, level: 0, started: false }, 80)), /Startar mikrofonen/);
  const listening = strip(lineView("› ", { mode: "listen", text: "x", seconds: 65, level: 0.3, started: true }, 80));
  assert.match(listening, /● Lyssnar 1:05 /);
  assert.match(listening, /tab eller ↵ klar · esc ångra/);
  assert.match(strip(lineView("› ", { mode: "write", text: "x" }, 80)), /Skriver ut…/);
  const noted = strip(lineView("› ", { mode: "type", text: "abc", notice: "Hörde inget" }, 80));
  assert.ok(noted.startsWith("› abc") && noted.endsWith("Hörde inget"));
});

test("a line can be typed, then spoken: what was heard lands at the end, and ↵ sends it", async () => {
  const d = fakeDictator("Anna om offertflödet");
  const { io, out } = scripted([["Möte med", "\t", "\t", "\r"]], 150);
  const text = await readLine("› ", { dictation: d, io });
  assert.equal(text, "Möte med Anna om offertflödet");
  assert.equal(d.listens, 1);
  assert.match(out(), /Lyssnar/);
  assert.match(out(), /Skriver ut…/);
});

test("talking: ↵ also stops, esc throws it away, and without dictation tab says why", async () => {
  let r = await readLine("› ", { dictation: fakeDictator("hej på dig"), io: scripted([["\t", "\r", "\r"]]).io });
  assert.equal(r, "hej på dig");
  const esc = scripted([["Text", "\t", "\x1b", "\r"]]);
  r = await readLine("› ", { dictation: fakeDictator("ska inte med"), io: esc.io });
  assert.equal(r, "Text");
  assert.match(esc.out(), /Ångrat/);
  const none = scripted([["\t", "x", "\r"]]);
  r = await readLine("› ", { dictation: fakeDictator("", "Prata in: KB-Whisper saknas (viska installera)"), io: none.io });
  assert.equal(r, "x");
  assert.match(none.out(), /KB-Whisper saknas/);
  const silent = scripted([["\t", "\t", "\r"]]);
  r = await readLine("› ", { dictation: fakeDictator(""), io: silent.io });
  assert.equal(r, "");
  assert.match(silent.out(), /Hörde inget/);
  r = await readLine("› ", { dictation: fakeDictator("x"), io: scripted([["\t", "\x03"]]).io });
  assert.equal(r, null, "ctrl-c while talking quits");
});

function parts(pcm: Buffer, heard = " Hej Anna. "): DictationParts & { starts: number; stops: number; sent: number } {
  const p = {
    starts: 0,
    stops: 0,
    sent: 0,
    missing: () => null,
    source: (on: { data: (b: Buffer) => void }) => {
      setTimeout(() => on.data(pcm), 1);
      return { stop: async () => {} };
    },
    speech: {
      start: async () => {
        p.starts++;
      },
      transcribe: async () => {
        p.sent++;
        return heard;
      },
      stop: async () => {
        p.stops++;
      },
    },
  };
  return p;
}

test("dictation: the server starts once, the text comes back clean, silence and slips give nothing", async () => {
  const p = parts(tone(1.5));
  const d = new Dictation(p);
  let l = d.listen();
  await wait(10);
  assert.equal(l.started(), true);
  assert.ok(l.level() > 0.1);
  assert.equal(await l.stop(), "Hej Anna.");
  l = d.listen();
  await wait(10);
  assert.equal(await l.stop(), "Hej Anna.");
  assert.equal(p.starts, 1, "whisper-server starts once and stays up");
  await d.close();
  assert.equal(p.stops, 1);

  const short = new Dictation(parts(tone(0.2)));
  l = short.listen();
  await wait(10);
  assert.equal(await l.stop(), "", "a slip of the finger is nothing");

  const mute = new Dictation(parts(Buffer.alloc(32_000)));
  l = mute.listen();
  await wait(10);
  await assert.rejects(l.stop(), /Mikrofonen ger bara tystnad/);

  const invented = new Dictation(parts(tone(1), "[BLANK_AUDIO]"));
  l = invented.listen();
  await wait(10);
  assert.equal(await l.stop(), "", "Whisper's inventions are dropped");

  const unused = parts(tone(1));
  await new Dictation(unused).close();
  assert.equal(unused.stops, 0, "nothing to stop if nobody talked");
});

test("dictation through whisper-server: the audio goes to 127.0.0.1 as WAV, in Swedish", async () => {
  const dir = mkdtempSync(join(tmpdir(), "viska-dikt-"));
  const seen = join(dir, "seen.json");
  process.env.FAKE_WHISPER_SEEN = seen;
  const speech = new Transcriber(FAKE_WHISPER, "/models/kb-whisper-large.bin", join(dir, "server.log"), "Mittbolag, Exempel El");
  const d = new Dictation({ ...parts(tone(2)), speech });
  const l = d.listen();
  await wait(50);
  assert.equal(await l.stop(), "Möte med Anna om offerterna.");
  await d.close();
  const got = JSON.parse(readFileSync(seen, "utf8"));
  assert.equal(got.language, "sv");
  assert.equal(got.prompt, "Mittbolag, Exempel El");
  assert.equal(got.riff, "RIFF");
  assert.ok(got.args.includes("127.0.0.1"));
  assert.equal(got.args[got.args.indexOf("-m") + 1], "/models/kb-whisper-large.bin");
});

test("which KB-Whisper dictation uses: large when it's there, small otherwise, or what the setting says", () => {
  const has = (names: string[]) => (p: string) => names.some((n) => p.endsWith(n));
  assert.equal(dictationModel({}, has(["kb-whisper-large-q5_0.bin", "kb-whisper-small-q5_0.bin"])), "large");
  assert.equal(dictationModel({}, has(["kb-whisper-small-q5_0.bin"])), "small");
  assert.equal(dictationModel({}, has([])), null);
  assert.equal(dictationModel({ VISKA_DICTATION_MODEL: "small" }, has(["kb-whisper-large-q5_0.bin", "kb-whisper-small-q5_0.bin"])), "small");
});

test("prep needs something to work from: a contact or what Isak said, and Claude", () => {
  const client = { name: "Exempel El", slug: "exempel-el", path: "/x.md" };
  assert.equal(canPrepare({ client, focus: null }, "/bin/claude"), true);
  assert.equal(canPrepare({ client: null, focus: "Ett nytt bolag, Acme, vill ha offerter" }, "/bin/claude"), true);
  assert.equal(canPrepare({ client: null, focus: null }, "/bin/claude"), false, "↵ ↵ still records at once");
  assert.equal(canPrepare({ client, focus: "x" }, null), false);
});

/** Kunder with two clients (one meeting with Exempel El) and a Privat contact. */
function world() {
  const t = testAreas("viska-chat-");
  const eff = t.by("kunder");
  writeFileSync(join(eff.contacts, "exempel-el.md"), "# Exempel El\n\nPilotkund. Domäner: exempelel.se");
  writeFileSync(join(eff.contacts, "annan-kund.md"), "# Annan Kund\n\nANNAN-KUNDS-HEMLIS");
  writeFileSync(join(t.by("privat").contacts, "acme.md"), "# Acme AB\n\nPRIVAT-HEMLIS");
  const m = join(eff.meetings, "2026-12-16 1000");
  mkdirSync(m, { recursive: true });
  writeFileSync(join(m, "möte.json"), JSON.stringify({ title: "Genomgång", length: 60, marks: [], area: "kunder", client: "Exempel El", clientSlug: "exempel-el" }));
  writeFileSync(join(m, "sammanfattning.md"), "Vi lovade bilavgift per område.");
  const o = join(eff.meetings, "2026-12-15 1000");
  mkdirSync(o, { recursive: true });
  writeFileSync(join(o, "möte.json"), JSON.stringify({ title: "Annat", length: 60, marks: [], area: "kunder", client: "Annan Kund", clientSlug: "annan-kund" }));
  writeFileSync(join(o, "sammanfattning.md"), "ANNAN-KUNDS-MÖTE");
  const client = listClients(eff.contacts).find((c) => c.slug === "exempel-el");
  if (!client) throw new Error("no client");
  return { t, eff, client };
}

test("the chat knows this contact and this area only, plus the brief and what Isak said", () => {
  const { t, eff, client } = world();
  const prompt = chatPrompt({
    area: eff,
    areas: t.areas,
    client,
    meetings: meetingsWith(eff.meetings, client),
    brief: "# Inför mötet med Exempel El\n## Läget\n- Pilot.",
    focus: "Vad lovade vi om bilavgiften?",
    meetingKind: "extern",
  });
  assert.ok(prompt.startsWith("Help Isak"));
  for (const want of ["Pilotkund", "Vi lovade bilavgift per område.", "## Läget", "Vad lovade vi om bilavgiften?", "external"]) assert.ok(prompt.includes(want), want);
  for (const never of ["ANNAN-KUNDS-HEMLIS", "ANNAN-KUNDS-MÖTE", "PRIVAT-HEMLIS"]) assert.ok(!prompt.includes(never), never);
  assert.match(prompt, /Linear/, "a client chat may read Linear, like the brief");

  const none = chatPrompt({ area: eff, areas: t.areas, client: null, meetings: [], brief: null, focus: "Acme vill ha offerter", meetingKind: null });
  assert.match(none, /Ingen kontakt vald/);
  assert.match(none, /Ingen inför-brief/);
  assert.ok(!none.includes("Pilotkund"));
});

test("the chat: Claude answers, notes what to remember, and an empty ↵ ends it for recording", async () => {
  const { t, eff, client } = world();
  const argsOut = join(t.root, "args.json");
  process.env.FAKE_CLAUDE_ARGS_OUT = argsOut;
  const session = chatSession(
    FAKE_CLAUDE,
    { area: eff, areas: t.areas, client, meetings: meetingsWith(eff.meetings, client), brief: null, focus: null, meetingKind: "extern" },
    join(t.root, "samtal.log"),
  );
  session.start();
  const { io, out } = scripted(["Vad lovade vi sist?\r", ["Påminn mig ", "\t", "\t", "\r"], "\r"]);
  const turns = await prepChat({ session, io, dictation: fakeDictator("att fråga om prislistan") });
  delete process.env.FAKE_CLAUDE_ARGS_OUT;
  assert.ok(turns);
  assert.equal(turns.length, 4);
  assert.deepEqual(turns[0], { who: "Isak", text: "Vad lovade vi sist?" });
  assert.match(turns[1]?.text ?? "", /Exempel El/);
  assert.equal(turns[2]?.text, "Påminn mig att fråga om prislistan");
  assert.equal(turns[3]?.text, "Noterat (fråga): prislistan");
  assert.match(out(), /│ · \(fake\) Om Exempel El/);
  assert.match(out(), /tab prata in · esc avsluta/);

  const { args, cwd } = JSON.parse(readFileSync(argsOut, "utf8")) as { args: string[]; cwd: string };
  assert.equal(args[args.indexOf("--model") + 1], "sonnet");
  assert.equal(args[args.indexOf("--permission-mode") + 1], "dontAsk");
  assert.ok(args.includes("Bash") && args.indexOf("Bash") > args.indexOf("--disallowedTools"), "Bash is refused");
  assert.ok(!args.includes("--effort"));
  assert.ok(cwd.startsWith(eff.contacts), "the prompt lives in the contact's folder, not the repo");
  assert.match(readFileSync(join(cwd, ".samtal-underlag.md"), "utf8"), /Pilotkund/);
});

test("the chat: esc quits, and a Claude that fails still lets ↵ record", async () => {
  const { t, eff } = world();
  const ctx = { area: t.by("privat"), areas: t.areas, client: null, meetings: [], brief: null, focus: "Intervju", meetingKind: null } as const;
  let session = chatSession(FAKE_CLAUDE, ctx, join(t.root, "s.log"));
  session.start();
  assert.equal(await prepChat({ session, io: scripted(["\x1b"]).io }), null);

  process.env.FAKE_CLAUDE_ERROR = "Not logged in";
  session = chatSession(FAKE_CLAUDE, { ...ctx, area: eff }, join(t.root, "s2.log"));
  session.start();
  const failing = scripted(["Hej?\r", "\r"]);
  const turns = await prepChat({ session, io: failing.io });
  delete process.env.FAKE_CLAUDE_ERROR;
  assert.deepEqual(turns, [{ who: "Isak", text: "Hej?" }]);
  assert.match(failing.out(), /✗ Claude: Not logged in/);
  assert.match(failing.out(), /↵ spelar in ändå/);
});

test("what the cards get: the brief and the chat, whichever there is", () => {
  const turns = [
    { who: "Isak" as const, text: "Påminn mig om grossisten" },
    { who: "Claude" as const, text: "Noterat: Grossisten." },
  ];
  assert.equal(forCards(null, []), null);
  assert.equal(forCards("# Brief", []), "# Brief");
  assert.equal(chatText(turns), "## Samtal före mötet\n\n**Isak:** Påminn mig om grossisten\n\n**Claude:** Noterat: Grossisten.");
  assert.equal(forCards("# Brief", turns), `# Brief\n\n${chatText(turns)}`);
  assert.equal(forCards(null, turns), chatText(turns));
});

test("Claude's markdown in the terminal: headings, bullets with a hanging indent, no emphasis marks", () => {
  const lines = renderMarkdown(
    "# Inför mötet med **Exempel El**\nKällor: kontaktfil\n## Läget\n- En **lång** punkt som måste brytas för att den inte får plats på en enda rad i terminalen\n1. Fråga om `grossisten`",
    40,
  ).map(strip);
  assert.equal(lines[0], "Inför mötet med Exempel El");
  assert.equal(lines[1], "Källor: kontaktfil");
  assert.equal(lines[2], "");
  assert.equal(lines[3], "Läget");
  assert.ok(lines[4]?.startsWith("· En lång punkt"));
  assert.ok(lines[5]?.startsWith("  ") && !lines[5]?.startsWith("  ·"), "the bullet's next line is indented");
  assert.ok(lines.every((l) => l.length <= 40));
  assert.equal(lines.at(-1), "1. Fråga om grossisten");
});
