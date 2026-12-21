import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Cards, parseCards, short, updateText } from "../src/cards/cards.js";
import { type Asker, ClaudeSession } from "../src/cards/claude.js";
import { intro, listClients, pickClient, writePrompt } from "../src/cards/context.js";
import type { Line } from "../src/meeting/transcript.js";
import { renderLive } from "../src/ui/live.js";
import { testAreas } from "./helpers.js";

const FAKE = fileURLToPath(new URL("./fake-claude.mjs", import.meta.url));
const kund = (start: number, text: string): Line => ({ who: "Kund", start, end: start + 2, text });
const du = (start: number, text: string): Line => ({ who: "Du", start, end: start + 2, text });

/** A Claude that answers from a list, and remembers what it was sent. */
class Scripted implements Asker {
  sent: string[] = [];
  constructor(private replies: (string | Error)[]) {}
  async ask(text: string) {
    this.sent.push(text);
    const r = this.replies.shift() ?? '{"cards":[]}';
    if (r instanceof Error) throw r;
    return r;
  }
  async stop() {}
}

const card = (kind: string, text: string, why = "") => JSON.stringify({ cards: [{ kind, text, why }] });

test("parseCards: plain JSON, a fenced block, other spellings of the kinds; anything else gives no cards", () => {
  assert.deepEqual(parseCards('{"cards":[{"kind":"svar","text":"Ja, via Graph.","detail":"Utkasten hamnar i er Outlook.","why":"Han frågade."}]}'), [
    { kind: "svar", text: "Ja, via Graph.", detail: "Utkasten hamnar i er Outlook.", why: "Han frågade." },
  ]);
  assert.equal(parseCards('{"cards":[{"kind":"svar","text":"Ja."}]}')[0]?.detail, "", "detail is optional");
  assert.equal(parseCards('Här:\n```json\n{"cards":[{"kind":"ta_upp","text":"Nämn röstknappen"}]}\n```')[0]?.kind, "ta upp");
  assert.equal(parseCards('{"cards":[{"kind":"Fråga","text":"Vem bestämmer?"}]}')[0]?.kind, "fråga");
  assert.deepEqual(parseCards('{"cards":[]}'), []);
  assert.deepEqual(parseCards("Jag vet inte."), []);
  assert.deepEqual(parseCards('{"cards":[{"kind":"skämt","text":"Hej"}]}'), []);
  assert.deepEqual(parseCards('{"cards":"nej"}'), []);
  assert.deepEqual(parseCards('{"cards":[{"kind":"svar","text":""}]}'), []);
});

test("short keeps a card to ten words", () => {
  assert.equal(short("ett två tre"), "ett två tre");
  assert.equal(short("1 2 3 4 5 6 7 8 9 10 11 12"), "1 2 3 4 5 6 7 8 9 10…");
});

test("updateText: the new lines as turns with their times, and a note when the client asked", () => {
  const text = updateText([kund(62, "Vi skriver offerter i Word."), kund(64.5, "Kan ni koppla mot Fortnox?")], true);
  assert.match(text, /^\[01:02–01:06\]/);
  assert.match(text, /Kund: Vi skriver offerter i Word\. Kan ni koppla mot Fortnox\?/);
  assert.match(text, /Kunden ställde just en fråga/);
  assert.doesNotMatch(updateText([du(0, "Hej")], false), /fråga/);
});

test("Cards asks every 20 seconds, at once for a client question, and lets an answer past the card gap", async () => {
  const claude = new Scripted([card("fråga", "Hur många offerter i veckan?"), card("svar", "Ja, Fortnox har öppet API.")]);
  const cards = new Cards(claude);
  const lines: Line[] = [du(1, "Hej Anna, hur går det?")];

  await cards.tick(5, lines);
  assert.equal(claude.sent.length, 1, "the first update goes at once");
  lines.push(kund(6, "Det är mycket nu."));
  await cards.tick(10, lines);
  assert.equal(claude.sent.length, 1, "nothing new for 20 seconds unless someone asks");
  assert.equal(cards.shown[0]?.text, "Hur många offerter i veckan?");

  lines.push(kund(12, "Kan ni koppla mot Fortnox?"));
  await cards.tick(13, lines);
  assert.equal(claude.sent.length, 2, "a client question is sent straight away");
  assert.match(claude.sent[1] ?? "", /Kan ni koppla mot Fortnox\?/);
  assert.doesNotMatch(claude.sent[1] ?? "", /Hej Anna/, "lines already sent aren't sent again");
  assert.equal(cards.shown[0]?.kind, "svar", "an answer gets through within the card gap");
  assert.equal(cards.shown.length, 2);

  await cards.tick(40, lines);
  assert.equal(claude.sent.length, 2, "no new lines, no update");
});

test("Cards drops cards inside the gap and repeats, keeps three on screen, and x hides the newest", async () => {
  const claude = new Scripted([
    card("fråga", "Hur många offerter i veckan?"),
    card("ta upp", "Nämn att utkasten hamnar i Outlook."),
    card("fråga", "Hur många offerter skriver ni i veckan?"),
    card("fråga", "Vem godkänner offerterna i dag?"),
    card("ta upp", "Bild i offerten går att lägga till."),
    card("fråga", "Hur lång tid tar ett platsbesök?"),
  ]);
  const cards = new Cards(claude, { askEvery: 0 });
  const lines: Line[] = [];
  for (const [i, at] of [0, 10, 40, 50, 80, 110].entries()) {
    lines.push(kund(at, `rad ${i}`));
    await cards.tick(at, lines);
  }
  assert.equal(claude.sent.length, 6);
  assert.deepEqual(
    cards.all.map((c) => c.text),
    ["Hur många offerter i veckan?", "Vem godkänner offerterna i dag?", "Bild i offerten går att lägga till.", "Hur lång tid tar ett platsbesök?"],
    "the card 10 s after the first and the near-repeat at 40 s are dropped",
  );
  assert.deepEqual(
    cards.shown.map((c) => c.at),
    [110, 80, 50],
  );
  cards.dismiss();
  assert.equal(cards.shown[0]?.text, "Bild i offerten går att lägga till.");
});

test("Cards stops quietly when Claude fails, and says so", async () => {
  const cards = new Cards(new Scripted([new Error("Not logged in · Please run /login")]));
  await cards.begin("Mötet börjar nu.");
  assert.match(cards.problem(0) ?? "", /^Inga fler kort: Not logged in/);
  await cards.tick(30, [kund(1, "Kan ni koppla mot Fortnox?")]);
  assert.equal(cards.all.length, 0);
});

test("Cards says when Claude is slow, and asks nothing new meanwhile", async () => {
  let release: (s: string) => void = () => {};
  const slow: Asker = { ask: () => new Promise((r) => (release = r)), stop: async () => {} };
  const cards = new Cards(slow, { slow: 60 });
  const pending = cards.tick(10, [kund(1, "Hej")]);
  assert.equal(cards.problem(30), null);
  assert.equal(cards.problem(75), "Korten väntar på svar från Claude.");
  release('{"cards":[]}');
  await pending;
  assert.equal(cards.problem(80), null);
});

test("ClaudeSession talks stream-json with Claude Code, one turn at a time", async () => {
  const dir = mkdtempSync(join(tmpdir(), "viska-cards-"));
  writeFileSync(join(dir, "prompt.md"), "Svara med JSON.");
  const session = new ClaudeSession(FAKE, { model: "haiku", promptFile: join(dir, "prompt.md"), cwd: dir, log: join(dir, "logg.txt") });
  session.start();
  const [a, b, c] = await Promise.all([
    session.ask("Mötet börjar nu."),
    session.ask("Kund: Kan ni koppla mot Fortnox?\n\n(Kunden ställde just en fråga.)"),
    session.ask("Kund: Vi har mest småjobb."),
  ]);
  assert.equal(a, '{"cards":[]}');
  assert.equal(parseCards(b)[0]?.kind, "svar");
  assert.equal(parseCards(c)[0]?.kind, "fråga", "the third turn gets a question, so the turns came in order");
  await session.stop();
});

test("ClaudeSession turns an error result into a rejected ask, and a missing claude too", async () => {
  const dir = mkdtempSync(join(tmpdir(), "viska-cards-"));
  writeFileSync(join(dir, "prompt.md"), "x");
  process.env.FAKE_CLAUDE_ERROR = "Not logged in · Please run /login";
  const session = new ClaudeSession(FAKE, { model: "haiku", promptFile: join(dir, "prompt.md"), cwd: dir, log: join(dir, "logg.txt") });
  session.start();
  await assert.rejects(session.ask("Hej"), /Not logged in/);
  await session.stop();
  delete process.env.FAKE_CLAUDE_ERROR;

  const gone = new ClaudeSession(join(dir, "finns-inte"), { model: "haiku", promptFile: join(dir, "prompt.md"), cwd: dir, log: join(dir, "logg.txt") });
  gone.start();
  await assert.rejects(gone.ask("Hej"));
});

test("context: contact files by name, their domains and addresses, --kund matching, a prompt with only this contact", () => {
  const t = testAreas("viska-kunder-");
  const area = t.by("kunder");
  const dir = area.contacts;
  writeFileSync(join(dir, "exempel-el.md"), "# Exempel El\n\nDomäner: exempelel.se, exempel-el.se\nE-post: Anna@Gmail.com\n\nElinstallation i Uppsala. Kostar $5.");
  writeFileSync(join(dir, "annan.md"), "# Annan Kund AB\n\nHemlig detalj.");
  const clients = listClients(dir);
  assert.deepEqual(
    clients.map((c) => c.name),
    ["Annan Kund AB", "Exempel El"],
  );
  const exempel = pickClient(clients, "exempel");
  assert.equal(exempel?.slug, "exempel-el");
  assert.deepEqual(exempel?.domains, ["exempelel.se", "exempel-el.se"]);
  assert.deepEqual(exempel?.emails, ["anna@gmail.com"]);
  assert.equal(pickClient(clients, "Exempel-El")?.slug, "exempel-el");
  assert.equal(pickClient(clients, "nobody"), null);

  const meetingDir = join(area.meetings, "2026-12-17 1000");
  mkdirSync(meetingDir, { recursive: true });
  const ctx = { area, areas: t.areas, client: exempel, meetingKind: "extern", focus: "Bilavgiften och vad vi lovade.", brief: "Inför: fråga om bilavgiften.", history: "## 2026-12-11 1200: Analys" };
  const prompt = readFileSync(writePrompt(meetingDir, ctx), "utf8");
  assert.match(prompt, /Elinstallation i Uppsala\. Kostar \$5\./);
  assert.match(prompt, /Om verksamheten/, "the repo's template when Isak has no om.md of his own");
  assert.match(prompt, /Isak's own business/);
  assert.match(prompt, /# What Isak wants from this call\n\nBilavgiften och vad vi lovade\./);
  assert.match(prompt, /An external meeting\./);
  assert.doesNotMatch(prompt, /Hemlig detalj/, "never another contact's file");
  assert.doesNotMatch(prompt, /\{\{/);
  assert.match(prompt, /Inför: fråga om bilavgiften\./);
  assert.match(prompt, /## 2026-12-11 1200: Analys/);
  const none = readFileSync(writePrompt(meetingDir, { area, areas: t.areas, client: null, meetingKind: null, focus: null, brief: null, history: null }), "utf8");
  assert.match(none, /Ingen kontaktfil vald/);
  assert.match(none, /Ingen förberedelse/);
  assert.match(intro(exempel, new Date(2026, 11, 16, 14, 0), "Bilavgiften"), /2026-12-16.*Med: Exempel El.*Isak vill: Bilavgiften/);
});

test("areas: a Privat call gets Isak's profile and the interview guidance, a Jobb call gets the employer and Isak, client work gets neither", () => {
  const t = testAreas("viska-om-");
  writeFileSync(t.by("privat").about, "# Om mig\n\nPM på Wehype. HEMLIG-PRIVAT");
  writeFileSync(t.by("jobb-acme").about, "# Acme\n\nIsak är PM. HEMLIG-ACME");
  writeFileSync(t.by("kunder").about, "# Mittbolag\n\nVi bygger automationer. HEMLIG-EFF");
  const write = (id: string) => {
    const area = t.by(id);
    const dir = join(area.meetings, "m");
    mkdirSync(dir, { recursive: true });
    return readFileSync(writePrompt(dir, { area, areas: t.areas, client: null, meetingKind: null, focus: null, brief: null, history: null }), "utf8");
  };
  const privat = write("privat");
  assert.match(privat, /## About Isak[\s\S]*HEMLIG-PRIVAT/);
  assert.match(privat, /Inget underlag: svara ärligt/, "never invents experience in an interview");
  assert.doesNotMatch(privat, /HEMLIG-EFF|HEMLIG-ACME/);
  const jobb = write("jobb-acme");
  assert.match(jobb, /HEMLIG-ACME/);
  assert.match(jobb, /HEMLIG-PRIVAT/, "Isak's own profile comes along to a job");
  assert.doesNotMatch(jobb, /HEMLIG-EFF/, "client work never reaches an employer's area");
  const eff = write("kunder");
  assert.match(eff, /HEMLIG-EFF/);
  assert.doesNotMatch(eff, /HEMLIG-PRIVAT|HEMLIG-ACME/, "nothing private or from an employer reaches client work");
});

test("the live view shows the newest card first, readable, with why on d, and room for the conversation", () => {
  const base = {
    elapsed: 130,
    levels: { Du: 0.2, Kund: 0.6 },
    lines: [kund(100, "Kan ni koppla mot Fortnox?")],
    waiting: 0,
    problems: [],
    notice: null,
  };
  const shown = [
    {
      kind: "svar" as const,
      text: "Ja, Fortnox har ett öppet API.",
      detail: "Offerten kan skapas direkt i Fortnox.",
      why: "Han frågade om bokföringen.",
      at: 120,
    },
    { kind: "fråga" as const, text: "Hur många offerter skriver ni i veckan?", detail: "Syns inte.", why: "", at: 70 },
  ];
  const plain = (rows: string[]) => rows.map((r) => r.replace(/\x1b\[[0-9;]*m/g, ""));
  const view = plain(renderLive({ ...base, cards: { shown, why: false } }, 60, 16));
  assert.equal(view.length, 16);
  assert.match(view[2] ?? "", /SVAR\]?\s+Ja, Fortnox har ett öppet API\.\s+nu$/);
  assert.match(view[3] ?? "", /^\s+Offerten kan skapas direkt i Fortnox\.$/, "the newest card says what to say");
  assert.match(view[4] ?? "", /FRÅGA\s+Hur många offerter skriver ni i veckan\?\s+01:10$/);
  assert.doesNotMatch(view.join("\n"), /Syns inte/, "older cards show the headline only");
  assert.ok(view.some((r) => /Kund\s+Kan ni koppla mot Fortnox\?/.test(r)));
  assert.match(view.at(-1) ?? "", /x göm · d varför/);
  assert.ok(view.every((r) => r.length <= 60), "nothing wider than the window");

  const withWhy = plain(renderLive({ ...base, cards: { shown, why: true } }, 60, 16));
  assert.match(withWhy[4] ?? "", /^\s+↳ Han frågade om bokföringen\.$/);

  const none = plain(renderLive({ ...base, cards: { shown: [], why: false } }, 60, 16));
  assert.match(none[2] ?? "", /Korten dyker upp här/);
  const off = plain(renderLive({ ...base, cards: null }, 60, 16));
  assert.doesNotMatch(off.join("\n"), /Korten|x göm/);
});

test("viska kolla reads claude auth status: subscription, API key or signed out", async () => {
  const { authState } = await import("../src/commands/check.js");
  assert.equal(authState('{"loggedIn": true, "authMethod": "claude.ai"}'), "abonnemang");
  assert.equal(authState('{"loggedIn": true, "authMethod": "api_key"}'), "api-nyckel");
  assert.equal(authState('{"loggedIn": false, "authMethod": "none"}'), "utloggad");
  assert.equal(authState("not json"), null);
});
