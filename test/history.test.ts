import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { importMeeting } from "../src/commands/importera.js";
import { KINDS } from "../src/areas.js";
import { type Client, createContact, findContact, listClients, writePrompt } from "../src/cards/context.js";
import { briefStillValid, cutMiddle, historyText, latestBrief, meetingsWith, whenShort } from "../src/cards/history.js";
import { cleanPass } from "../src/meeting/after.js";
import { briefArgs, NEVER_TOOLS, READ_ONLY_TOOLS, summarize, writeBrief } from "../src/prep/prep.js";
import { testAreas } from "./helpers.js";

const FAKE = fileURLToPath(new URL("./fake-claude.mjs", import.meta.url));

/** A meetings folder and a clients folder with two clients, and meetings with each, with none, and old ones. */
function world() {
  const t = testAreas("viska-hist-");
  const area = t.by("kunder");
  const root = t.root;
  const meetings = area.meetings;
  const clients = area.contacts;
  writeFileSync(join(clients, "exempel-el.md"), "# Exempel El\n\nElinstallation.");
  writeFileSync(join(clients, "annan.md"), "# Annan AB\n\nVVS.");
  const meeting = (stamp: string, info: object, transcript: string, summary?: string) => {
    const dir = join(meetings, stamp);
    mkdirSync(dir);
    writeFileSync(join(dir, "möte.json"), JSON.stringify({ title: `Möte ${stamp}`, length: 60, marks: [], ...info }));
    writeFileSync(join(dir, "transkript.md"), transcript);
    if (summary) writeFileSync(join(dir, "sammanfattning.md"), summary);
    return dir;
  };
  meeting("2026-12-11 1400", { client: "Exempel El", clientSlug: "exempel-el" }, "Analys: offerter i Word.", "## Beslut\n- Börja med offerter.");
  meeting("2026-12-16 1100", { client: "Exempel El" }, "Avstämning: bilavgift per område?");
  meeting("2026-12-15 0900", { client: "Annan AB", clientSlug: "annan" }, "HEMLIGT från Annan AB");
  meeting("2026-12-14 0900", {}, "Möte utan kund");
  meeting("2026-12-13 0900", { client: "Exempel El", clientSlug: "exempel-el-gammal" }, "Fel slug, annan kund med samma namn");
  const [annan, exempel] = listClients(clients) as [Client, Client];
  return { root, meetings, clients, exempel, annan, meeting, t, area };
}

test("history: only this client's meetings, newest first, the current meeting left out", () => {
  const w = world();
  const found = meetingsWith(w.meetings, w.exempel);
  assert.deepEqual(
    found.map((m) => m.stamp),
    ["2026-12-16 1100", "2026-12-11 1400"],
    "by slug, or by name when the meeting has no slug; never another client's, never one without a client",
  );
  assert.equal(found[1]?.summary, "## Beslut\n- Börja med offerter.");
  assert.equal(found[0]?.summary, null);
  assert.deepEqual(
    meetingsWith(w.meetings, w.exempel, join(w.meetings, "2026-12-16 1100")).map((m) => m.stamp),
    ["2026-12-11 1400"],
  );
  assert.deepEqual(
    meetingsWith(w.meetings, w.annan).map((m) => m.stamp),
    ["2026-12-15 0900"],
  );

  const h = historyText(found);
  assert.match(h.text, /Avstämning: bilavgift per område\?/);
  assert.match(h.text, /Börja med offerter/);
  assert.doesNotMatch(h.text, /HEMLIGT|utan kund|Fel slug/);
  assert.ok(h.text.indexOf("2026-12-16") < h.text.indexOf("2026-12-11"), "newest first");
});

test("history: a summary goes in whole, long transcripts are cut in the middle, and the budget holds", () => {
  const long = `START ${"ord ".repeat(20_000)} SLUT`;
  assert.equal(cutMiddle("kort", 100), "kort");
  const cut = cutMiddle(long, 1_000);
  assert.ok(cut.startsWith("START") && cut.endsWith("SLUT") && cut.length < 1_100);

  const m = (stamp: string, summary: string | null, transcript: string) => ({
    dir: "",
    stamp,
    title: stamp,
    length: 0,
    imported: false,
    summary,
    transcript,
  });
  const h = historyText(
    [m("2026-12-16 1100", null, long), m("2026-12-11 1400", "Kort sammanfattning", long), m("2026-12-01 1000", null, long)],
    21_000,
  );
  assert.ok(h.text.length <= 21_500, `within the budget: ${h.text.length}`);
  assert.match(h.text, /Kort sammanfattning/);
  assert.deepEqual(
    h.left.map((x) => x.stamp),
    ["2026-12-01 1000"],
  );
  assert.match(h.text, /Äldre möten som inte fick plats: 2026-12-01 1000/);
  assert.equal(historyText([]).text, "Inga tidigare möten sparade.");
});

test("brief: the newest one, and only while no meeting has come since", () => {
  const w = world();
  assert.equal(latestBrief(w.clients, w.exempel), null);
  mkdirSync(join(w.clients, "exempel-el"));
  writeFileSync(join(w.clients, "exempel-el", "inför-2026-12-16 0900.md"), "gammal");
  writeFileSync(join(w.clients, "exempel-el", "inför-2026-12-16 1600.md"), "ny");
  const brief = latestBrief(w.clients, w.exempel);
  assert.equal(brief?.text, "ny");
  const past = meetingsWith(w.meetings, w.exempel);
  assert.equal(briefStillValid(brief as { stamp: string }, past), true);
  assert.equal(briefStillValid({ stamp: "2026-12-16 0900" }, past), false, "a meeting at 11:00 came after it");
  assert.equal(whenShort("2026-12-11 1400", new Date(2026, 11, 16)), "11 dec");
  assert.equal(whenShort("2026-12-16 1400", new Date(2026, 11, 16)), "i dag 14:00");
});

test("importera: a transcript from before Viska becomes a meeting with the client; never re-transcribed", async () => {
  const w = world();
  const file = join(w.root, "tldv.txt");
  writeFileSync(file, "[00:00] Hej och välkommen.\n[00:05] Vi kör offerter i Word.");
  const opts = { file, client: "exempel", date: "2026-12-10", time: "14:30", title: "Introsamtal" };
  assert.equal(importMeeting(opts, w.t.areas), 0);
  const dir = join(w.meetings, "2026-12-10 1430");
  const info = JSON.parse(readFileSync(join(dir, "möte.json"), "utf8"));
  assert.equal(info.clientSlug, "exempel-el");
  assert.equal(info.imported, "tldv.txt");
  assert.match(readFileSync(join(dir, "transkript.md"), "utf8"), /Vi kör offerter i Word/);
  assert.equal(meetingsWith(w.meetings, w.exempel).at(-1)?.stamp, "2026-12-10 1430");

  assert.equal(importMeeting(opts, w.t.areas), 1, "the same time twice is refused");
  assert.equal(importMeeting({ ...opts, time: "15:00", client: "nobody" }, w.t.areas), 1);
  assert.equal(importMeeting({ ...opts, time: "15:00", date: "11 dec" }, w.t.areas), 1);
  await assert.rejects(cleanPass(dir, "whisper-cli", "model", "", () => {}), /ingen inspelning/);
  assert.match(readFileSync(join(dir, "transkript.md"), "utf8"), /Vi kör offerter i Word/, "the text is still there");
});

test("förbered: a summary with no tools at all, then a brief that may only read", async () => {
  const w = world();
  const [newest] = meetingsWith(w.meetings, w.exempel);
  const path = await summarize(FAKE, w.area, w.exempel, newest as never, "opus");
  assert.match(readFileSync(path, "utf8"), /Sammanfattat av Claude \(opus\).*\n\n## Vad mötet handlade om\n- \(fake\) Avstämning/);
  assert.equal(meetingsWith(w.meetings, w.exempel)[0]?.summary?.includes("(fake)"), true);

  const { path: brief, denied } = await writeBrief(
    FAKE,
    { area: w.area, areas: w.t.areas, client: w.exempel, meetings: meetingsWith(w.meetings, w.exempel), focus: "Bilavgiften" },
    new Date(2026, 11, 17, 8, 30),
  );
  assert.equal(brief, join(w.clients, "exempel-el", "inför-2026-12-17 0830.md"));
  const text = readFileSync(brief, "utf8");
  assert.match(text, /^# Inför mötet med Exempel El/);
  assert.match(text, /2 möten \(fake\)/, "it was given both meetings");
  assert.match(text, /Nekades under förberedelsen: mcp__claude_ai_Composio_MCP__COMPOSIO_MULTI_EXECUTE_TOOL/);
  assert.deepEqual(denied, ["mcp__claude_ai_Composio_MCP__COMPOSIO_MULTI_EXECUTE_TOOL"]);
  assert.equal(latestBrief(w.clients, w.exempel)?.stamp, "2026-12-17 0830");
  assert.ok(!readdirSync(w.clients).includes("annan"), "nothing written for the other client");
});

test("förbered: what may run unattended is reading, and anything that writes or sends is refused twice over", () => {
  for (const t of READ_ONLY_TOOLS) assert.match(t, /^mcp__claude_ai_(Linear|Claude_Docs)__(list_\*|get_\*|search_\*|read|query)$/);
  const denied = (name: string) =>
    NEVER_TOOLS.some((p) => new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`).test(name));
  for (const name of [
    "mcp__claude_ai_Composio_MCP__COMPOSIO_MULTI_EXECUTE_TOOL",
    "mcp__claude_ai_Composio_MCP__COMPOSIO_REMOTE_WORKBENCH",
    "mcp__claude_ai_Gmail__send_message",
    "mcp__claude_ai_Gmail__create_draft",
    "mcp__claude_ai_Linear__save_issue",
    "mcp__claude_ai_Linear__delete_comment",
    "mcp__claude_ai_Claude_Docs__update",
    "mcp__claude_ai_Slack__slack_send_message",
    "Bash",
    "Write",
  ])
    assert.ok(denied(name), `${name} is refused`);
  for (const name of ["mcp__claude_ai_Linear__list_issues", "mcp__claude_ai_Linear__get_issue", "mcp__claude_ai_Claude_Docs__read"])
    assert.ok(!denied(name), `${name} may still read`);
  assert.ok(existsSync(FAKE));
});

test("areas: a contact is found in its own area, a name in two areas needs --område, import lands in that area", () => {
  const t = testAreas("viska-hitta-");
  writeFileSync(join(t.by("kunder").contacts, "acme.md"), "# Acme\n\nDomäner: acme-kund.se");
  writeFileSync(join(t.by("privat").contacts, "acme.md"), "# Acme\n\nDomäner: acme.se");
  writeFileSync(join(t.by("privat").contacts, "beta.md"), "# Beta AB");
  const beta = findContact(t.areas, "beta");
  assert.ok("found" in beta && beta.found.area.id === "privat");
  const both = findContact(t.areas, "acme");
  assert.ok("error" in both && /flera områden \(kunder, privat\).*--område/.test(both.error));
  const one = findContact(t.areas, "acme", "privat");
  assert.ok("found" in one && one.found.area.id === "privat");
  assert.ok("error" in findContact(t.areas, "acme", "nej"));

  const file = join(t.root, "intervju.txt");
  writeFileSync(file, "Berätta om dig själv.");
  assert.equal(importMeeting({ file, client: "acme", date: "2026-12-10" }, t.areas), 1, "ambiguous: refused");
  assert.equal(importMeeting({ file, client: "acme", date: "2026-12-10", area: "privat" }, t.areas), 0);
  assert.ok(existsSync(join(t.by("privat").meetings, "2026-12-10 1200", "möte.json")));
  assert.ok(!existsSync(join(t.by("kunder").meetings, "2026-12-10 1200")), "nothing in the other area");
  const info = JSON.parse(readFileSync(join(t.by("privat").meetings, "2026-12-10 1200", "möte.json"), "utf8"));
  assert.equal(info.area, "privat");

  const made = createContact(t.by("privat"), "Acme", "acme", { domain: "acme.se" });
  assert.equal(made.slug, "acme-2", "never overwrites a contact");
  assert.deepEqual(made.domains, ["acme.se"]);
});

test("areas: the brief for a job call sees only Privat: Isak's profile and that company, never client work or an employer", async () => {
  const t = testAreas("viska-brief-");
  const privat = t.by("privat");
  const eff = t.by("kunder");
  writeFileSync(privat.about, "# Om mig\n\nPM. PROFIL-OK");
  writeFileSync(eff.about, "# Mittbolag\n\nHEMLIG-EFF");
  writeFileSync(t.by("jobb-acme").about, "# Acme\n\nHEMLIG-JOBB");
  writeFileSync(join(eff.contacts, "kund.md"), "# Kund AB\n\nHEMLIG-KUND");
  const em = join(eff.meetings, "2026-12-16 1000");
  mkdirSync(em, { recursive: true });
  writeFileSync(join(em, "möte.json"), JSON.stringify({ title: "Kundmöte", length: 1, marks: [], client: "Kund AB", clientSlug: "kund" }));
  writeFileSync(join(em, "transkript.md"), "HEMLIG-MÖTE");
  writeFileSync(join(privat.contacts, "bolaget.md"), "# Bolaget AB\n\nDomäner: bolaget.se\nSökt: produktchef. BOLAG-OK");
  const bolaget = listClients(privat.contacts)[0] as Client;
  const out = join(t.root, "input.txt");
  process.env.FAKE_CLAUDE_INPUT_OUT = out;
  await writeBrief(FAKE, { area: privat, areas: t.areas, client: bolaget, meetings: meetingsWith(privat.meetings, bolaget), focus: "Fråga om teamet" }, new Date(2026, 11, 17, 9, 0));
  delete process.env.FAKE_CLAUDE_INPUT_OUT;
  const input = readFileSync(out, "utf8");
  assert.match(input, /PROFIL-OK/);
  assert.match(input, /BOLAG-OK/);
  assert.match(input, /Fråga om teamet/);
  assert.match(input, /## Att lyfta fram/);
  assert.doesNotMatch(input, /HEMLIG-(EFF|KUND|MÖTE|JOBB)/);
  assert.ok(existsSync(join(privat.contacts, "bolaget")), "the brief lands next to the contact, in Privat");

  const privatArgs = briefArgs(privat, "opus");
  assert.deepEqual(privatArgs.slice(privatArgs.indexOf("--allowedTools") + 1, privatArgs.indexOf("--disallowedTools")), KINDS.privat.briefTools);
  const jobbArgs = briefArgs(t.by("jobb-acme"), "opus");
  assert.ok(jobbArgs.includes("--strict-mcp-config") && !jobbArgs.includes("--allowedTools"), "no tools at all for a work brief");
});

test("isolation: nothing from another area ever reaches writePrompt or the brief, even for a contact with the same name", async () => {
  const t = testAreas("viska-isolering-");
  const secret = { kunder: "HEMLIG-KUNDER", privat: "HEMLIG-PRIVAT", "jobb-acme": "HEMLIG-JOBB" } as const;
  const ids = Object.keys(secret) as (keyof typeof secret)[];
  for (const id of ids) {
    const area = t.by(id);
    writeFileSync(area.about, `# ${id}\n\nOM-${secret[id]}`);
    writeFileSync(join(area.contacts, "acme.md"), `# Acme\n\nDomäner: acme.se\n\nFIL-${secret[id]}`);
    const m = join(area.meetings, "2026-12-16 1000");
    mkdirSync(m, { recursive: true });
    writeFileSync(join(m, "möte.json"), JSON.stringify({ title: "Acme", length: 1, marks: [], area: id, client: "Acme", clientSlug: "acme" }));
    writeFileSync(join(m, "transkript.md"), `MÖTE-${secret[id]}`);
    mkdirSync(join(area.contacts, "acme"), { recursive: true });
    writeFileSync(join(area.contacts, "acme", "inför-2026-12-17 0800.md"), `BRIEF-${secret[id]}`);
  }
  for (const id of ids) {
    const found = findContact(t.areas, "acme", id);
    assert.ok("found" in found);
    const { area, client } = found.found;
    // As record.ts builds the cards' context.
    const past = meetingsWith(area.meetings, client);
    const brief = latestBrief(area.contacts, client);
    const dir = join(area.meetings, "2026-12-17 1000");
    mkdirSync(dir, { recursive: true });
    const prompt = readFileSync(
      writePrompt(dir, { area, areas: t.areas, client, meetingKind: "extern", focus: null, brief: brief?.text ?? null, history: historyText(past).text }),
      "utf8",
    );
    // As förbered writes the brief.
    const out = join(t.root, `input-${id}.txt`);
    process.env.FAKE_CLAUDE_INPUT_OUT = out;
    await writeBrief(FAKE, { area, areas: t.areas, client, meetings: past }, new Date(2026, 11, 17, 9, 0));
    delete process.env.FAKE_CLAUDE_INPUT_OUT;
    const input = readFileSync(out, "utf8");
    for (const [what, text] of [["cards", prompt], ["brief", input]] as const) {
      assert.match(text, new RegExp(`FIL-${secret[id]}`), `${what}: its own contact file`);
      assert.match(text, new RegExp(`MÖTE-${secret[id]}`), `${what}: its own meetings`);
      const allowed = id === "jobb-acme" ? [secret[id], secret.privat] : [secret[id]];
      for (const other of ids.map((o) => secret[o]).filter((s) => !s.startsWith(secret[id]))) {
        const leaks = [...text.matchAll(new RegExp(`(OM|FIL|MÖTE|BRIEF)-${other}`, "g"))].map((m) => m[0]);
        const ok = leaks.every((l) => l === `OM-${other}` && allowed.includes(other));
        assert.ok(ok, `${what} in ${id} got ${leaks.join(", ")}`);
      }
    }
    assert.match(prompt, new RegExp(`BRIEF-${secret[id]}`), "the cards get this area's brief");
  }
});
