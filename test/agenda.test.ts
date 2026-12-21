// The agenda: written by any Claude into ~/Viska/inkorg, picked up for the right meeting only, followed by the
// cards in the call, and handed to the follow-up with what was left.

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  addItem,
  agendaLine,
  agendaMarkdown,
  agendaPrompt,
  emptyAgenda,
  findAgenda,
  inboxDir,
  kindOfHeading,
  markDone,
  MAX_ITEMS,
  nextOpen,
  notesFromChat,
  parseAgenda,
} from "../src/agenda/agenda.js";
import { makePlan, meetingFiles } from "../src/after/plan.js";
import { Cards, parseCards, parseDone, warnBefore } from "../src/cards/cards.js";
import type { Asker } from "../src/cards/claude.js";
import { listClients, writePrompt } from "../src/cards/context.js";
import type { Line } from "../src/meeting/transcript.js";
import { agendaLines } from "../src/commands/record.js";
import { renderLive } from "../src/ui/live.js";
import { testAreas } from "./helpers.js";

const FAKE = fileURLToPath(new URL("./fake-claude.mjs", import.meta.url));
const plain = (rows: string[]) => rows.map((r) => r.replace(/\x1b\[[0-9;]*m/g, ""));
const today = (d = new Date()) => d.toLocaleDateString("sv-SE");

const EXEMPEL = `# Agenda: Exempel El
Kontakt: exempel-el
Datum: ${today()}
Längd: 30 min
Mål: Ett ja till pilotstart i januari.

## Ta upp
- ! Hur offertflödet blir steg för steg
- Prissättningen (måste)
## Visa
- [ ] Offertutkastet i Outlook
## Fråga
- Vem godkänner offerter i dag?
- Prislistan, när kommer den?
## Beslut
- [!] Pilotstart 15 januari?
## Underlag
- Presentationen: tre steg, ingen ny app.
`;

test("an agenda from markdown: fields, kinds, musts, and the rest as notes", () => {
  const a = parseAgenda(EXEMPEL, "/x.md");
  assert.equal(a.title, "Exempel El");
  assert.equal(a.contact, "exempel-el");
  assert.equal(a.date, today());
  assert.equal(a.minutes, 30);
  assert.equal(a.goal, "Ett ja till pilotstart i januari.");
  assert.deepEqual(
    a.items.map((i) => [i.id, i.kind, i.text, i.must]),
    [
      ["a1", "ta upp", "Hur offertflödet blir steg för steg", true],
      ["a2", "ta upp", "Prissättningen", true],
      ["a3", "visa", "Offertutkastet i Outlook", false],
      ["a4", "fråga", "Vem godkänner offerter i dag?", false],
      ["a5", "fråga", "Prislistan, när kommer den?", false],
      ["a6", "beslut", "Pilotstart 15 januari?", true],
    ],
  );
  assert.match(a.notes, /Presentationen: tre steg/);
  assert.equal(kindOfHeading("Questions to ask"), "fråga");
  assert.equal(kindOfHeading("Demo"), "visa");
  assert.equal(kindOfHeading("Decisions"), "beslut");
  assert.equal(kindOfHeading("Bakgrund"), null);
  const many = parseAgenda(`## Fråga\n${Array.from({ length: 30 }, (_, i) => `- Fråga ${i}`).join("\n")}`);
  assert.equal(many.items.length, MAX_ITEMS);
});

test("the inbox gives this meeting's agenda only: this area, this contact, today", () => {
  const t = testAreas("viska-agenda-");
  const eff = t.by("kunder");
  writeFileSync(join(eff.contacts, "exempel-el.md"), "# Exempel El\n");
  writeFileSync(join(eff.contacts, "annan-kund.md"), "# Annan Kund\n");
  writeFileSync(join(t.by("privat").contacts, "exempel-el.md"), "# Exempel El\n");
  const [exempel, annan] = ["exempel-el", "annan-kund"].map((s) => listClients(eff.contacts).find((c) => c.slug === s));
  if (!exempel || !annan) throw new Error("clients");
  const inbox = inboxDir(t.root);
  mkdirSync(inbox, { recursive: true });
  const put = (name: string, md: string, daysOld = 0) => {
    writeFileSync(join(inbox, name), md);
    const when = new Date(Date.now() - daysOld * 86_400_000);
    utimesSync(join(inbox, name), when, when);
  };
  const tomorrow = today(new Date(Date.now() + 86_400_000));
  put("1-annan.md", "# Annan\nKontakt: Annan Kund\n## Fråga\n- ANNAN-HEMLIS");
  put("2-imorgon.md", `# I morgon\nKontakt: exempel-el\nDatum: ${tomorrow}\n## Fråga\n- I MORGON`);
  put("3-privat.md", "# Privat\nOmråde: privat\nKontakt: Exempel El\n## Fråga\n- PRIVAT-HEMLIS");
  put("4-gammal.md", "# Gammal\nKontakt: exempel-el\n## Fråga\n- GAMMAL", 5);
  put("5-namn.md", "# Med namn\nKontakt: Exempel El\n## Fråga\n- MED NAMN", 1);
  put("6-ingen.md", "# Utan kontakt\n## Ta upp\n- UTAN KONTAKT");

  assert.equal(findAgenda(inbox, eff, exempel)?.items[0]?.text, "MED NAMN", "undated and fresh, by name");
  put("7-idag.md", EXEMPEL);
  assert.equal(findAgenda(inbox, eff, exempel)?.title, "Exempel El", "the newest for this contact");
  assert.equal(findAgenda(inbox, eff, annan)?.items[0]?.text, "ANNAN-HEMLIS");
  assert.equal(findAgenda(inbox, t.by("privat"), exempel)?.items[0]?.text, "PRIVAT-HEMLIS", "Område: privat stays in Privat");
  assert.equal(findAgenda(inbox, eff, null)?.items[0]?.text, "UTAN KONTAKT", "no contact: only an agenda without one");
  assert.equal(findAgenda(join(t.root, "finns-inte"), eff, exempel), null);

  // What the cards are told: this agenda, and nothing from the others in the inbox.
  const meeting = join(eff.meetings, "2026-12-19 1000");
  mkdirSync(meeting, { recursive: true });
  const prompt = readFileSync(
    writePrompt(meeting, {
      area: eff,
      areas: t.areas,
      client: exempel,
      meetingKind: "extern",
      focus: null,
      brief: null,
      history: null,
      agenda: agendaPrompt(findAgenda(inbox, eff, exempel)),
    }),
    "utf8",
  );
  assert.match(prompt, /- a6 \[beslut, måste\] Pilotstart 15 januari\?/);
  for (const never of ["ANNAN-HEMLIS", "PRIVAT-HEMLIS", "I MORGON", "GAMMAL", "UTAN KONTAKT"]) assert.ok(!prompt.includes(never), never);
});

test("what the prep chat notes becomes agenda items; repeats are skipped", () => {
  const notes = notesFromChat([
    "Noterat (fråga): Prislistan.",
    "- (fake) svar\n- Noterat (Beslut): pilotstart",
    "Noterat: utan sort räknas inte",
    "Noterat (okänd): inte heller",
  ]);
  assert.deepEqual(notes, [
    { kind: "fråga", text: "Prislistan." },
    { kind: "beslut", text: "pilotstart" },
  ]);
  let a = emptyAgenda("Exempel El");
  for (const n of notes) a = addItem(a, n.kind, n.text);
  a = addItem(a, "fråga", "prislistan");
  assert.deepEqual(
    a.items.map((i) => [i.id, i.kind, i.text]),
    [
      ["a1", "fråga", "Prislistan"],
      ["a2", "beslut", "pilotstart"],
    ],
  );
});

test("ticking off: the next item is the first open must; the line and the markdown say how far the call got", () => {
  const a = parseAgenda(EXEMPEL);
  assert.equal(nextOpen(a)?.id, "a1");
  assert.deepEqual(markDone(a, ["a1", "a9", "x"], 300), ["a1"]);
  assert.deepEqual(markDone(a, ["a1"], 400), [], "already done");
  assert.equal(nextOpen(a)?.id, "a2");
  assert.equal(agendaLine(a), "Agenda 1/6 · nästa: Ta upp: Prissättningen");
  markDone(a, ["a2", "a3", "a4", "a5", "a6"], 900);
  assert.equal(agendaLine(a), "Agenda 6/6 · allt avklarat");
  const md = agendaMarkdown(parseAgenda(EXEMPEL));
  assert.match(md, /## Beslut\n- ○ Pilotstart 15 januari\? \(måste\)/);
  a.items[0] && (a.items[0].done = true);
  assert.match(agendaMarkdown(a), /- ✓ Hur offertflödet blir steg för steg \(5:00\) \(måste\)/);
  assert.equal(agendaPrompt(null), "Ingen agenda.");
});

class Scripted implements Asker {
  constructor(private replies: string[]) {}
  async ask() {
    return this.replies.shift() ?? '{"cards":[]}';
  }
  async stop() {}
}
const kund = (start: number, text: string): Line => ({ who: "Kund", start, end: start + 2, text });

test("the cards follow the agenda: done ticks items off, a nudge carries its item, a late one is dropped", async () => {
  assert.deepEqual(parseDone('{"cards":[],"done":["a2","hej",3,"a10"]}'), ["a2", "a10"]);
  assert.equal(parseCards('{"cards":[{"kind":"fråga","text":"Grossisten?","agenda":"a5"}]}')[0]?.agenda, "a5");
  assert.equal(parseCards('{"cards":[{"kind":"fråga","text":"Grossisten?","agenda":"nej"}]}')[0]?.agenda, undefined);

  const a = parseAgenda(EXEMPEL);
  const cards = new Cards(
    new Scripted([
      JSON.stringify({ cards: [{ kind: "fråga", text: "Fråga om prislistan nu", agenda: "a5" }], done: ["a1"] }),
      JSON.stringify({ cards: [{ kind: "ta upp", text: "Ta upp offertflödet", agenda: "a1" }] }),
    ]),
    { agenda: a, askEvery: 0, cardGap: 0 },
  );
  await cards.tick(30, [kund(20, "Vi väntar på en lista från grossisten.")]);
  assert.equal(a.items[0]?.done, true);
  assert.equal(a.items[0]?.doneAt, 30);
  assert.equal(cards.shown[0]?.agenda, "a5");
  await cards.tick(60, [kund(20, "x"), kund(50, "Offerterna tar tid.")]);
  assert.equal(cards.all.length, 1, "a nudge for an item already covered is dropped");
});

test("near the planned end, the musts still open come once, past the queue", async () => {
  assert.equal(warnBefore(1800), 450);
  assert.equal(warnBefore(3600), 600);
  assert.equal(warnBefore(120), 60);
  const a = parseAgenda(EXEMPEL);
  markDone(a, ["a1"], 100);
  const cards = new Cards(new Scripted([JSON.stringify({ cards: [{ kind: "fråga", text: "Hur många offerter i veckan?" }] })]), {
    agenda: a,
    endsAt: 1800,
    askEvery: 0,
  });
  await cards.tick(1300, [kund(1290, "Ja.")]);
  assert.equal(cards.all.length, 1);
  await cards.tick(1349, []);
  assert.equal(cards.all.length, 1, "not yet");
  await cards.tick(1350, []);
  assert.equal(cards.all.length, 2, "the warning skips the 30-second gap");
  const warning = cards.shown[0];
  assert.equal(warning?.kind, "ta upp");
  assert.equal(warning?.text, "Kvar: Prissättningen, Pilotstart 15 januari?");
  assert.match(warning?.detail ?? "", /Beslut: Pilotstart 15 januari\?/);
  assert.match(warning?.why ?? "", /8 min kvar/);
  await cards.tick(1500, []);
  assert.equal(cards.all.length, 2, "once");

  const allDone = parseAgenda(EXEMPEL);
  markDone(allDone, ["a1", "a2", "a6"], 10);
  const quiet = new Cards(new Scripted([]), { agenda: allDone, endsAt: 600 });
  await quiet.tick(590, []);
  assert.equal(quiet.all.length, 0, "no musts open, no warning");
});

test("the live view: one agenda line above the cards, the whole list on a, and the keys to go with it", () => {
  const a = parseAgenda(EXEMPEL);
  markDone(a, ["a1"], 100);
  const base = { elapsed: 130, levels: { Du: 0.2, Kund: 0.6 }, lines: [kund(100, "Hej")], waiting: 0, problems: [], notice: null, protoKey: false };
  const shown = [{ kind: "svar" as const, text: "Ja, det går.", detail: "", why: "", at: 120 }];
  const view = plain(renderLive({ ...base, cards: { shown, why: false }, agenda: { agenda: a, list: false } }, 70, 18));
  assert.equal(view[2]?.trim(), "Agenda 1/6 · nästa: Ta upp: Prissättningen");
  assert.match(view[3] ?? "", /SVAR/);
  assert.match(view.at(-1) ?? "", /a agenda/);
  const list = plain(renderLive({ ...base, cards: { shown, why: false }, agenda: { agenda: a, list: true } }, 70, 18));
  assert.match(list[2] ?? "", /^ 1 ✓ {2}Ta upp: Hur offertflödet/);
  assert.match(list[7] ?? "", /^ 6 ! {2}Beslut: Pilotstart/);
  assert.ok(!list.some((l) => l.includes("SVAR")), "the list replaces the cards");
  assert.match(list.at(-1) ?? "", /1–9 bocka av · a tillbaka/);
  assert.ok(view.every((l) => l.length <= 70) && list.every((l) => l.length <= 70));
  const before = plain(agendaLines(a, 60, "~/Viska/inkorg/x.md"));
  assert.equal(before[0], "Agenda 6 punkter, 3 måste · ~/Viska/inkorg/x.md");
  assert.equal(before[1], "Mål: Ett ja till pilotstart i januari.");
  assert.equal(before.at(-1), "! Beslut: Pilotstart 15 januari?");
});

test("the follow-up is told what the agenda left open", async () => {
  const t = testAreas("viska-agenda-efter-");
  const area = t.by("kunder");
  writeFileSync(join(area.contacts, "exempel-el.md"), "# Exempel El\n");
  const dir = join(area.meetings, "2026-12-19 1000");
  mkdirSync(dir, { recursive: true });
  const a = parseAgenda(EXEMPEL);
  markDone(a, ["a1", "a3"], 400);
  writeFileSync(join(dir, "möte.json"), JSON.stringify({ title: "Möte", length: 1800, marks: [], client: "Exempel El", clientSlug: "exempel-el", agenda: a }));
  writeFileSync(join(dir, "transkript.md"), "# Möte\n\n**Kund** Hej.");
  const input = join(t.root, "input.txt");
  process.env.FAKE_CLAUDE_INPUT_OUT = input;
  await makePlan(FAKE, meetingFiles(dir, area), area, "opus");
  delete process.env.FAKE_CLAUDE_INPUT_OUT;
  const sent = readFileSync(input, "utf8");
  assert.match(sent, /## Kvar från agendan/);
  assert.match(sent, /- ✓ Hur offertflödet blir steg för steg \(06:40\)/);
  assert.match(sent, /- ○ Pilotstart 15 januari\? \(måste\)/);
});
