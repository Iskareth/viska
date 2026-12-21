import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { handoverArgs, htmlText, launchClaude, renderChecklist, renderEmail, writeHandover } from "../src/after/handover.js";
import { emailFile, makePlan, meetingFiles, parsePlan, savedPlan } from "../src/after/plan.js";
import { KINDS } from "../src/areas.js";
import { testAreas } from "./helpers.js";

const FAKE = fileURLToPath(new URL("./fake-claude.mjs", import.meta.url));
const plain = (rows: string[]) => rows.map((r) => r.replace(/\x1b\[[0-9;]*m/g, ""));

function meeting() {
  const t = testAreas("viska-efter-");
  const area = t.by("kunder");
  const root = t.root;
  const clients = area.contacts;
  const dir = join(area.meetings, "2026-12-17 1000");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(clients, "exempel-el.md"), "# Exempel El\n\nElinstallation.");
  writeFileSync(
    join(dir, "möte.json"),
    JSON.stringify({
      title: "Möte 2026-12-17 10:00: Exempel El",
      length: 1800,
      marks: [{ at: 600 }],
      client: "Exempel El",
      clientSlug: "exempel-el",
      cards: [{ kind: "svar", text: "Ja, det går.", detail: "I er Outlook.", why: "", at: 300 }],
    }),
  );
  writeFileSync(join(dir, "transkript.md"), "# Möte\n\n**Kund** Vi skriver offerter i Word.\n**Du** Då gör vi utkast där.");
  return { root, clients, dir, area, t };
}

test("parsePlan: a plan from a code block, unknown kinds and empty titles dropped, at most six actions", () => {
  const plan = parsePlan(
    'Här:\n```json\n{"summary":"## Beslut\\n- Ja","actions":[{"kind":"mejl","title":"Tack","on":true},{"kind":"Linear","title":"Bygg","items":["A","",3]},{"kind":"x","title":"Nej"},{"kind":"annat","title":""}],"email":{"to":"Anna","html":"<p>Hej</p>"},"insights":"- **Fakta** X"}\n```',
  );
  assert.ok(plan);
  assert.deepEqual(
    plan.actions.map((a) => [a.kind, a.title, a.on, a.items]),
    [
      ["mejl", "Tack", true, []],
      ["linear", "Bygg", false, ["A"]],
    ],
  );
  assert.equal(plan.email?.subject, "Tack för i dag", "a subject even if none was given");
  assert.equal(parsePlan('{"actions":[]}'), null, "no summary, no plan");
  assert.equal(parsePlan("Jag kan inte."), null);
  const many = { summary: "x", actions: Array.from({ length: 9 }, (_, i) => ({ kind: "annat", title: `T${i}` })) };
  assert.equal(parsePlan(JSON.stringify(many))?.actions.length, 6);
});

test("htmlText and emailFile: the email readable in a terminal, and as a whole HTML file", () => {
  assert.equal(
    htmlText("<p>Hej Anna,</p><p>Tack &amp; hej.</p><ul><li>Ett</li><li>Två</li></ul><p>Isak</p>"),
    "Hej Anna,\n\nTack & hej.\n\n- Ett\n- Två\n\nIsak",
  );
  const file = emailFile({ to: "Anna", subject: "Tack <3", html: "<p>Hej</p>" });
  assert.match(file, /^<!doctype html>/);
  assert.match(file, /<title>Tack &lt;3<\/title>/);
  assert.match(file, /<p>Hej<\/p>/);
});

test("makePlan: one run with no tools, and the files Isak and Claude Code read afterwards", async () => {
  const w = meeting();
  const plan = await makePlan(FAKE, meetingFiles(w.dir, w.area), w.area, "opus");
  assert.equal(plan.actions.length, 4, "the unknown kind is dropped");
  assert.match(readFileSync(join(w.dir, "sammanfattning.md"), "utf8"), /Sammanfattat av Claude \(opus\).*\n\n## Vad mötet handlade om/);
  assert.match(readFileSync(join(w.dir, "efter", "mejl.html"), "utf8"), /Tack för i dag, Exempel El\./, "the client file reached the prompt");
  assert.match(readFileSync(join(w.dir, "efter", "insikter.md"), "utf8"), /\*\*Fakta\*\* De skriver offerter i Word/);
  assert.deepEqual(savedPlan(w.dir), plan, "the plan is kept, so viska efter can come back to it");
});

test("the checklist: summary first, then the actions with their boxes, and it fits the window", () => {
  const plan = parsePlan(
    JSON.stringify({
      summary: `## Vad mötet handlade om\n${Array.from({ length: 30 }, (_, i) => `- Punkt ${i}`).join("\n")}`,
      actions: [
        { kind: "mejl", title: "Tack och nästa steg", on: true },
        { kind: "linear", title: "Två saker", items: ["Bilavgift per område", "Bild i offerten"], on: false },
      ],
      email: { to: "Anna", subject: "Tack", html: "<p>Hej Anna,</p><p>Tack.</p>" },
    }),
  );
  assert.ok(plan);
  const view = plain(renderChecklist("Möte 17 dec", plan, [true, false], 64, 20));
  assert.equal(view.length, 20);
  assert.ok(view.every((r) => [...r].length <= 64), "nothing wider than the window");
  assert.match(view.join("\n"), /\[x\] 1  Mejl\s+Tack och nästa steg/);
  assert.match(view.join("\n"), /\[ \] 2  Linear\s+Två saker: Bilavgift per område, Bild i offert…/);
  assert.match(view.join("\n"), /… hela i sammanfattning\.md/);
  assert.match(view.at(-1) ?? "", /1–2 bocka · m mejlet · ↵ starta Claude · q senare/);
  const email = plain(renderEmail(plan, 64));
  assert.ok(email.includes(" Till: Anna"));
  assert.ok(email.some((l) => /^ {2}Tack\.$/.test(l)));
});

test("the handover: överlämning.md lists what was ticked, in order, and Claude Code starts with Viska's rules", async () => {
  const w = meeting();
  const plan = await makePlan(FAKE, meetingFiles(w.dir, w.area), w.area, "opus");
  const h = {
    dir: w.dir,
    kind: "kunder" as const,
    areaDir: w.area.dir,
    title: "Möte 17 dec",
    clientName: "Exempel El",
    clientFile: join(w.clients, "exempel-el.md"),
  };
  const md = readFileSync(writeHandover(h, plan, [true, false, false, true]), "utf8");
  assert.match(md, /## Isak bockade i: gör de här, i den här ordningen\n\n1\. \*\*Mejl: Tack och nästa steg\*\*.*\n2\. \*\*Kundinsikter: Tre nya saker om kunden\*\*/);
  assert.match(md, /## Inte valt nu\n\n- Linear: Två saker att bygga\n- Underlag: Guiden för Microsoft 365/);
  assert.match(md, /`efter\/mejl\.html`: förslaget till mejl\. Inget utkast finns än/);
  assert.match(md, /kundfil: .*exempel-el\.md/);

  const args = handoverArgs(h, "opus");
  assert.match(args[args.indexOf("--append-system-prompt-file") + 1] ?? "", /overlamning-kunder\.md$/);
  assert.equal(args[args.indexOf("--add-dir") + 1], w.area.dir, "Claude Code may reach this area's folder, no other");
  assert.ok(!args[0]?.startsWith("-"), "the prompt comes first");
  assert.equal(args[args.indexOf("--model") + 1], "opus");
  assert.ok(existsSync(args[args.indexOf("--append-system-prompt-file") + 1] ?? ""));
  assert.ok(!args.includes("-p") && !args.includes("--dangerously-skip-permissions"), "interactive, Isak approves");

  const out = join(w.root, "args.json");
  process.env.FAKE_CLAUDE_ARGS_OUT = out;
  assert.equal(await launchClaude(FAKE, h, "opus"), 0);
  delete process.env.FAKE_CLAUDE_ARGS_OUT;
  assert.equal(JSON.parse(readFileSync(out, "utf8")).cwd, w.dir, "Claude Code works in the meeting folder");
  assert.match(readFileSync(join(w.dir, "efter", "gjort.md"), "utf8"), /Mejl: Tack och nästa steg/);
});

test("the follow-up differs by area: job calls get Notion, prep and tasks, never an email; work gets the jobb rules", async () => {
  const t = testAreas("viska-efter-privat-");
  const privat = t.by("privat");
  writeFileSync(join(privat.contacts, "acme-ab.md"), "# Acme AB\n\nDomäner: acme.se");
  const dir = join(privat.meetings, "2026-12-17 1400");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "möte.json"), JSON.stringify({ title: "Intervju", length: 1800, marks: [], area: "privat", client: "Acme AB", clientSlug: "acme-ab", focus: "Fråga om teamet" }));
  writeFileSync(join(dir, "transkript.md"), "# Intervju\n\n**Kund** Berätta om dig själv.\n**Du** Jag är PM.");
  const plan = await makePlan(FAKE, meetingFiles(dir, privat), privat, "opus");
  assert.deepEqual(
    plan.actions.map((a) => a.kind),
    ["notion", "förberedelse", "uppgifter"],
    "only the kinds Privat offers survive",
  );
  assert.equal(plan.email, null, "no email in Privat");
  assert.ok(!existsSync(join(dir, "efter", "mejl.html")));
  assert.deepEqual(KINDS.privat.actions, ["notion", "förberedelse", "uppgifter", "annat"]);
  const args = handoverArgs({ dir, kind: "privat", areaDir: privat.dir, title: "Intervju", clientName: "Acme AB", clientFile: null }, "opus");
  assert.match(args[args.indexOf("--append-system-prompt-file") + 1] ?? "", /overlamning-privat\.md$/);
  const jobb = handoverArgs({ dir, kind: "jobb", areaDir: t.by("jobb-acme").dir, title: "X", clientName: null, clientFile: null }, "opus");
  assert.match(jobb[jobb.indexOf("--append-system-prompt-file") + 1] ?? "", /overlamning-jobb\.md$/);
  assert.ok(existsSync(jobb[jobb.indexOf("--append-system-prompt-file") + 1] ?? ""));
});
