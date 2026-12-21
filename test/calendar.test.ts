import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type CalEvent, eventsToday, listCalendarAccounts, localStamp, normalizeEvent } from "../src/calendar/composio.js";
import { classify, current, matchContact } from "../src/calendar/classify.js";
import { listClients } from "../src/cards/context.js";
import { linkCalendar, suggestArea } from "../src/commands/calendar.js";
import { applyKeys, visible } from "../src/start/input.js";
import { askIntent, intentPrompt, parseIntent } from "../src/start/intent.js";
import { describe, fromIntent, renderToday } from "../src/start/start.js";
import { TEST_AREAS, testAreas } from "./helpers.js";

const FAKE = fileURLToPath(new URL("./fake-claude.mjs", import.meta.url));
const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

// A stand-in for Composio's API: /api/v3.1 answers 404 when `old` is set, so the client must fall back to /api/v3.
let server: Server;
let url = "";
const seen: { method: string; path: string; key: string | undefined; body: unknown }[] = [];
let old = false;
let deny = false;
const event = (id: string, start: string, end: string, summary: string, attendees: object[]) => ({
  id,
  status: "confirmed",
  summary,
  start: { dateTime: start },
  end: { dateTime: end },
  attendees,
  hangoutLink: "https://meet.google.com/abc",
});

before(async () => {
  server = createServer(async (req: IncomingMessage, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const path = req.url ?? "";
    seen.push({ method: req.method ?? "", path, key: req.headers["x-api-key"] as string | undefined, body: raw ? JSON.parse(raw) : null });
    if (deny) return res.writeHead(401).end("{}");
    if (old && path.startsWith("/api/v3.1/")) return res.writeHead(404).end("{}");
    if (path.includes("/connected_accounts")) {
      return res.end(
        JSON.stringify({
          items: [
            { id: "ca_eff", status: "ACTIVE", toolkit: { slug: "googlecalendar" } },
            { id: "ca_priv", status: "ACTIVE", toolkit: { slug: "googlecalendar" } },
            { id: "ca_gmail", status: "ACTIVE", toolkit: { slug: "gmail" } },
          ],
        }),
      );
    }
    if (path.includes("/tools/execute/GOOGLECALENDAR_EVENTS_LIST")) {
      const body = JSON.parse(raw) as { connected_account_id: string };
      if (body.connected_account_id === "ca_broken") return res.end(JSON.stringify({ successful: false, error: "403 insufficient scope" }));
      const items =
        body.connected_account_id === "ca_eff"
          ? [
              event("e2", "2026-12-17T13:00:00+01:00", "2026-12-17T13:30:00+01:00", "Mittbolag × Exempel El", [
                { email: "isak@mittbolag.se", self: true },
                { email: "anna@exempelel.se" },
                { email: "rum-1@resource.calendar.google.com", resource: true },
              ]),
              event("e1", "2026-12-17T09:00:00+01:00", "2026-12-17T09:30:00+01:00", "Planering", [{ email: "isak@mittbolag.se", self: true }]),
              { id: "e3", status: "cancelled", summary: "Inställt", start: { dateTime: "2026-12-17T15:00:00+01:00" }, end: { dateTime: "2026-12-17T16:00:00+01:00" } },
            ]
          : [];
      return res.end(JSON.stringify({ successful: true, error: null, data: { summary: body.connected_account_id === "ca_eff" ? "isak@mittbolag.se" : "isak.test@gmail.com", items } }));
    }
    res.writeHead(404).end("{}");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const addr = server.address();
  url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  process.env.VISKA_COMPOSIO_URL = url;
});
after(() => {
  server.close();
  delete process.env.VISKA_COMPOSIO_URL;
});

test("Composio: lists calendar accounts and reads today's events, by plain read-only calls, on v3.1 or v3", async () => {
  seen.length = 0;
  old = false;
  const accounts = await listCalendarAccounts("nyckel-123");
  assert.deepEqual(
    accounts.map((a) => a.id),
    ["ca_eff", "ca_priv"],
    "only Google Calendar accounts",
  );
  const now = new Date(2026, 11, 17, 12, 50);
  const { calendar, events } = await eventsToday("nyckel-123", "ca_eff", now);
  assert.equal(calendar, "isak@mittbolag.se");
  assert.deepEqual(
    events.map((e) => e.title),
    ["Planering", "Mittbolag × Exempel El"],
    "in time order, cancelled ones left out",
  );
  assert.deepEqual(events[1]?.attendees, [{ email: "anna@exempelel.se", name: null }], "not Isak, not the room");
  assert.equal(events[1]?.link, "https://meet.google.com/abc");
  const call = seen.find((s) => s.path.includes("EVENTS_LIST"));
  assert.equal(call?.method, "POST");
  assert.equal(call?.key, "nyckel-123");
  assert.match(call?.path ?? "", /^\/api\/v3\.1\/tools\/execute\/GOOGLECALENDAR_EVENTS_LIST$/);
  const args = (call?.body as { arguments: Record<string, unknown> }).arguments;
  assert.equal(args.timeMin, localStamp(new Date(2026, 11, 17)));
  assert.equal(args.timeMax, localStamp(new Date(2026, 11, 18)));
  assert.equal(args.singleEvents, true);
  assert.ok(seen.every((s) => s.path.includes("connected_accounts") || s.path.includes("GOOGLECALENDAR_EVENTS_LIST")), "nothing but reading");

  seen.length = 0;
  old = true;
  assert.equal((await listCalendarAccounts("k")).length, 2);
  assert.deepEqual(
    seen.map((s) => s.path.split("?")[0]),
    ["/api/v3.1/connected_accounts", "/api/v3/connected_accounts"],
    "falls back to v3 on 404",
  );
  old = false;
});

test("Composio: a refused key and a failed read say so, without the key", async () => {
  deny = true;
  await assert.rejects(listCalendarAccounts("hemlig-nyckel"), (e: Error) => /viska nyckel/.test(e.message) && !e.message.includes("hemlig"));
  deny = false;
  await assert.rejects(eventsToday("k", "ca_broken"), /insufficient scope/);
});

test("localStamp: a local time with its offset", () => {
  assert.match(localStamp(new Date(2026, 11, 17, 0, 0)), /^2026-12-17T00:00:00[+-]\d{2}:\d{2}$/);
});

const ev = (attendees: string[], over: Partial<CalEvent> = {}): CalEvent => ({
  id: "x",
  title: "Möte",
  start: new Date(2026, 11, 17, 10),
  end: new Date(2026, 11, 17, 11),
  allDay: false,
  attendees: attendees.map((email) => ({ email, name: null })),
  calendar: null,
  link: null,
  account: "ca",
  ...over,
});

test("classify: internal when everyone else is one of us, external otherwise; the contact by address or domain", () => {
  const t = testAreas("viska-klass-");
  const eff = t.by("kunder");
  writeFileSync(join(eff.contacts, "exempel-el.md"), "# Exempel El\n\nDomäner: exempelel.se");
  writeFileSync(join(eff.contacts, "anna.md"), "# Anna Privat\n\nE-post: anna.kund@gmail.com");
  const contacts = listClients(eff.contacts);

  const ext = classify(ev(["anna@exempelel.se"]), eff, contacts);
  assert.equal(ext.meetingKind, "extern");
  assert.equal(ext.client?.slug, "exempel-el");
  assert.equal(classify(ev(["kollega@mittbolag.se"]), eff, contacts).meetingKind, "intern");
  assert.equal(classify(ev([]), eff, contacts).meetingKind, "intern", "alone in the calendar: internal");
  assert.equal(classify(ev(["anna.kund@gmail.com"]), eff, contacts).client?.slug, "anna", "an exact address works on public domains");
  assert.equal(matchContact(contacts, "someone@gmail.com"), null, "a public domain never matches by domain");

  const unknown = classify(ev(["lars@nyttbolag.se"]), eff, contacts);
  assert.equal(unknown.client, null);
  assert.deepEqual(unknown.suggestion, { name: "Nyttbolag", slug: "nyttbolag", domain: "nyttbolag.se", email: "lars@nyttbolag.se" });
  const pub = classify(ev(["per.persson@hotmail.com"]), eff, contacts);
  assert.equal(pub.suggestion?.domain, null);

  const privat = t.by("privat");
  assert.equal(classify(ev(["isak.test@gmail.com"]), privat, []).meetingKind, "intern", "his own address in Privat");
  assert.equal(classify(ev(["recruiter@acme.se"]), privat, []).meetingKind, "extern");
});

test("current: the meeting going on (from ten minutes before), else the next within an hour", () => {
  const a = { event: ev([], { id: "a", start: new Date(2026, 11, 17, 10), end: new Date(2026, 11, 17, 11) }) };
  const b = { event: ev([], { id: "b", start: new Date(2026, 11, 17, 13), end: new Date(2026, 11, 17, 14) }) };
  assert.equal(current([a, b], new Date(2026, 11, 17, 9, 52))?.event.id, "a");
  assert.equal(current([a, b], new Date(2026, 11, 17, 10, 40))?.event.id, "a");
  assert.equal(current([a, b], new Date(2026, 11, 17, 12, 15))?.event.id, "b");
  assert.equal(current([a, b], new Date(2026, 11, 17, 11, 30)), null);
});

test("viska kalender: suggests the area by address and links the calendar to one area only", () => {
  assert.equal(suggestArea(TEST_AREAS, "isak@mittbolag.se")?.id, "kunder");
  assert.equal(suggestArea(TEST_AREAS, "isak.test@gmail.com")?.id, "privat");
  assert.equal(suggestArea(TEST_AREAS, "isak.other@gmail.com")?.id, "privat", "a public address goes to Privat");
  assert.equal(suggestArea(TEST_AREAS, "isak@okant.se"), null);
  const linked = linkCalendar(TEST_AREAS, "privat", "ca_priv", "isak.private@gmail.com");
  assert.equal(linked.find((a) => a.id === "privat")?.calendar, "ca_priv");
  assert.ok(linked.find((a) => a.id === "privat")?.own.includes("isak.private@gmail.com"));
  const moved = linkCalendar(linked, "kunder", "ca_priv", "isak@mittbolag.se");
  assert.equal(moved.find((a) => a.id === "privat")?.calendar, undefined, "a calendar belongs to one area");
  assert.deepEqual(moved.find((a) => a.id === "kunder")?.own, ["mittbolag.se"], "already one of us: not added twice");
});

test("the line input: typing, dictation in one chunk, backspace, enter and esc; long text shows its end", () => {
  let r = applyKeys("", "Mötet med Exempel");
  assert.equal(r.text, "Mötet med Exempel");
  r = applyKeys(r.text, "\x7f\x7f");
  assert.equal(r.text, "Mötet med Exemp");
  r = applyKeys(r.text, "el nu\r");
  assert.deepEqual(r, { text: "Mötet med Exempel nu", done: true, cancel: false, talk: false });
  assert.equal(applyKeys("x", "\x1b").cancel, true);
  assert.equal(applyKeys("x", "\x1b[A").text, "x", "arrows do nothing");
  const line = visible("› ", "a".repeat(200), 40);
  assert.ok(line.length <= 40 && line.startsWith("› …"));
});

test("the dictated start: Claude is told names only, and its answer is checked against what exists", async () => {
  const t = testAreas("viska-start-");
  const eff = t.by("kunder");
  writeFileSync(join(eff.contacts, "exempel-el.md"), "# Exempel El\n\nDomäner: exempelel.se\n\nHEMLIG-INNEHÅLL");
  writeFileSync(join(t.by("privat").contacts, "acme.md"), "# Acme AB\n\nDomäner: acme.se");
  const today = [classify(ev(["anna@exempelel.se"], { id: "e2", title: "Mittbolag × Exempel El", start: new Date(2026, 11, 17, 13), end: new Date(2026, 11, 17, 13, 30) }), eff)];

  const prompt = intentPrompt("Mötet med Exempel nu om bilavgiften", t.areas, today, new Date(2026, 11, 17, 12, 55));
  assert.match(prompt, /exempel-el \(Exempel El\)/);
  assert.match(prompt, /acme \(Acme AB\)/);
  assert.match(prompt, /id: e2; 13:00–13:30; "Mittbolag × Exempel El"; area: kunder; extern; contact: exempel-el/);
  assert.doesNotMatch(prompt, /HEMLIG-INNEHÅLL/, "names only, never what the files say");

  const intent = await askIntent(FAKE, "Mötet med Exempel nu om bilavgiften", t.areas, today, t.root);
  assert.deepEqual(intent, {
    area: "kunder",
    contact: "exempel-el",
    newContact: null,
    meetingKind: "extern",
    event: "e2",
    focus: "bilavgiften",
    prepare: true,
  });
  const start = fromIntent(intent as NonNullable<typeof intent>, t.areas, today);
  assert.equal(describe(start), "Kunder · extern · Exempel El");
  assert.equal(start.event, "Mittbolag × Exempel El");

  assert.equal(parseIntent('{"area":"nej"}', t.areas, today), null, "an unknown area is no answer");
  const invented = parseIntent('{"area":"privat","contact":"pagatt","meetingKind":"extern","focus":"null"}', t.areas, today);
  assert.equal(invented?.contact, null, "an invented slug is never used");
  assert.equal(invented?.newContact, "pagatt");
  assert.equal(invented?.focus, null);
  assert.equal(parseIntent("```json\n{\"area\":\"privat\",\"prepare\":false}\n```", t.areas, today)?.prepare, false);

  const job = await askIntent(FAKE, "Intervju med Volvo om produktrollen, direkt", t.areas, [], t.root);
  assert.equal(job?.area, "privat");
  assert.equal(job?.newContact, "Volvo");
  assert.equal(job?.prepare, false);
});

test("the start screen lists today's meetings with the marked one, area, kind and contact", () => {
  const t = testAreas("viska-idag-");
  const eff = t.by("kunder");
  writeFileSync(join(eff.contacts, "exempel-el.md"), "# Exempel El\n\nDomäner: exempelel.se");
  const a = classify(ev(["anna@exempelel.se"], { title: "Mittbolag × Exempel El", start: new Date(2026, 11, 17, 13), end: new Date(2026, 11, 17, 13, 30) }), eff);
  const b = classify(ev(["x@acme.se"], { title: "Intervju", start: new Date(2026, 11, 17, 15), end: new Date(2026, 11, 17, 16) }), t.by("privat"));
  const lines = renderToday([a, b], a, 80).map(plain);
  assert.match(lines[0] ?? "", /^▸ 13:00–13:30  Mittbolag × Exempel El\s+Kunder · extern · Exempel El$/);
  assert.match(lines[1] ?? "", /^ {2}15:00–16:00  Intervju\s+Privat · extern$/);
  assert.ok(lines.every((l) => l.length <= 76));
});

test("normalizeEvent: all-day events, video links in the location, no attendees", () => {
  const e = normalizeEvent({ id: "d", summary: "Ledig", start: { date: "2026-12-17" }, end: { date: "2026-12-18" } }, "ca", null);
  assert.equal(e?.allDay, true);
  const loc = normalizeEvent(
    { id: "z", summary: "Teams", start: { dateTime: "2026-12-17T10:00:00+01:00" }, end: { dateTime: "2026-12-17T11:00:00+01:00" }, location: "Möte: https://teams.microsoft.com/l/abc" },
    "ca",
    null,
  );
  assert.equal(loc?.link, "https://teams.microsoft.com/l/abc");
  assert.deepEqual(loc?.attendees, []);
});
