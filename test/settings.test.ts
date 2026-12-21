// viska inställningar shows every setting with the command that changes it; viska spela-in skips the start screen.

import assert from "node:assert/strict";
import { test } from "node:test";
import { settingsRows } from "../src/commands/settings.js";
import { areasOf, type Config } from "../src/config.js";
import { DEFAULT_AREAS } from "../src/areas.js";
import { chooseStart, describe } from "../src/start/start.js";

const config: Config = {
  mic: "2",
  root: "/Users/isak/Viska",
  areas: DEFAULT_AREAS,
  vocabulary: "Exempel El, offert",
  cards: true,
  protoBase: "origin/main",
};

test("every setting has a value and a way to change it", () => {
  const rows = settingsRows(config, { micName: "MacBook Pro-mikrofon", composio: false, appRepo: null, name: "Anna Andersson" });
  const byName = Object.fromEntries(rows.map(([n, v, how]) => [n, { v, how }]));
  assert.equal(byName.Namn?.v, "Anna Andersson");
  assert.equal(byName.Namn?.how, 'viska inställningar namn "…"');
  assert.equal(byName.Mikrofon?.v, "[2] MacBook Pro-mikrofon");
  assert.equal(byName.Mikrofon?.how, "viska mikrofoner");
  assert.equal(byName["Composio-nyckel"]?.v, "saknas");
  assert.equal(byName.Kort?.how, "viska inställningar kort av");
  assert.match(byName.Kalendrar?.v ?? "", /Kunder: ingen/);
  for (const [, v, how] of rows) {
    assert.ok(v.length > 0);
    assert.match(how, /^viska /);
  }
});

test("viska spela-in: no questions, the first area, no contact, no prep", async () => {
  const start = await chooseStart(config, { claudeBin: null, direct: true });
  assert.ok(start);
  assert.equal(start.area.id, areasOf(config)[0]!.id);
  assert.equal(start.client, null);
  assert.equal(start.prepare, false);
  const privat = await chooseStart(config, { claudeBin: null, direct: true, area: "privat" });
  assert.equal(privat?.area.id, "privat");
  assert.equal(describe(privat!), "Privat · intern eller extern? · ingen kontakt");
});

test("the name: prompts carry {{användare}} and {{förnamn}} until Viska fills them in", async () => {
  const { personalise } = await import("../src/user.js");
  const u = { användare: "Anna Andersson", förnamn: "Anna" };
  assert.equal(personalise("You are helping {{användare}}. Sign it {{förnamn}}.", u), "You are helping Anna Andersson. Sign it Anna.");
  const { readdirSync, readFileSync } = await import("node:fs");
  for (const f of readdirSync("context")) assert.doesNotMatch(readFileSync(`context/${f}`, "utf8"), /\bIsak\b/, `${f} names no one`);
});
