// `viska kolla`: what Viska needs on this Mac, what's there and how to get the rest.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { inboxDir } from "../agenda/agenda.js";
import { findAppRepo } from "../proto/prototype.js";
import { listClients } from "../cards/context.js";
import { composioKey } from "../calendar/composio.js";
import { areasOf, loadConfig, MODELS, modelPath } from "../config.js";
import { atLeast, find, listMics, macVersion } from "../tools.js";
import { COLORS, dim, paint, tilde } from "../ui/term.js";

type Item = { ok: boolean | null; name: string; detail: string };

/** What `claude auth status` says, read as: signed in on the subscription, on an API key, or not at all. */
export function authState(json: string): "abonnemang" | "api-nyckel" | "utloggad" | null {
  try {
    const s = JSON.parse(json) as { loggedIn?: boolean; authMethod?: string };
    if (!s.loggedIn) return "utloggad";
    return /api.?key|console/i.test(s.authMethod ?? "") ? "api-nyckel" : "abonnemang";
  } catch {
    return null;
  }
}

function claudeItem(claude: string | null): Item {
  if (!claude) return { ok: null, name: "Claude Code", detail: "saknas (kort, förberedelse, efterarbete): https://claude.com/claude-code" };
  let state: ReturnType<typeof authState> = null;
  try {
    state = authState(execFileSync(claude, ["auth", "status"], { encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "ignore"] }));
  } catch (e) {
    // Signed out, it answers the same JSON but exits with an error.
    state = authState(String((e as { stdout?: unknown }).stdout ?? ""));
  }
  if (state === "utloggad") return { ok: false, name: "Claude Code", detail: `${tilde(claude)}: inte inloggad. Kör claude och logga in med ditt konto.` };
  if (state === "api-nyckel")
    return { ok: null, name: "Claude Code", detail: `${tilde(claude)}: inloggad med en API-nyckel, inte abonnemanget (det kostar per anrop)` };
  return { ok: true, name: "Claude Code", detail: `${tilde(claude)}${state ? ": inloggad på abonnemanget" : ""}` };
}

export function inventory(): Item[] {
  const mac = macVersion();
  const ffmpeg = find("ffmpeg");
  const server = find("whisper-server");
  const cli = find("whisper-cli");
  const audiotee = find("audiotee");
  const claude = find("claude");
  const items: Item[] = [
    {
      ok: mac ? atLeast(mac, [14, 2]) : false,
      name: "macOS",
      detail: mac ? `${mac.join(".")}${atLeast(mac, [14, 2]) ? "" : ": datorns ljud kräver 14.2 eller senare"}` : "Viska spelar in på macOS",
    },
    { ok: !!ffmpeg, name: "ffmpeg", detail: ffmpeg ? tilde(ffmpeg) : "saknas (mikrofonen): viska installera" },
    {
      ok: !!server && !!cli,
      name: "whisper.cpp",
      detail: server && cli ? tilde(server) : "saknas (transkriberingen): viska installera",
    },
    { ok: !!audiotee, name: "audiotee", detail: audiotee ? tilde(audiotee) : "saknas (datorns ljud): viska installera" },
    claudeItem(claude),
  ];
  const appRepo = findAppRepo(loadConfig().appRepo, homedir());
  const pnpm = find("pnpm");
  items.push({
    ok: appRepo && pnpm ? true : null,
    name: "app-repo",
    detail: !appRepo
      ? 'hittas inte: sätt "appRepo" i ~/.viska/config.json för prototyper under mötet'
      : !pnpm
        ? `${tilde(appRepo)}, men pnpm saknas (prototyper): corepack enable`
        : `${tilde(appRepo)} (prototyper under mötet)`,
  });
  // Each area: its contacts, and whether its calendar is linked.
  const config = loadConfig();
  const key = composioKey();
  items.push({
    ok: key ? true : null,
    name: "Composio-nyckel",
    detail: key ? "finns (kalendrarna läses, inget skrivs)" : "saknas: viska nyckel, sedan viska kalender (dagens möten vid start)",
  });
  for (const area of areasOf(config)) {
    const contacts = listClients(area.contacts);
    items.push({
      ok: contacts.length ? true : null,
      name: area.name,
      detail: [
        contacts.length ? `${contacts.length} kontakter` : "inga kontakter än",
        area.calendar ? "kalender kopplad" : "ingen kalender",
        existsSync(area.about) ? "om.md finns" : area.kind === "kunder" ? "om.md: repots standard" : "ingen om.md",
        tilde(area.dir),
      ].join(" · "),
    });
  }
  // The agendas other Claude sessions leave for Viska (src/agenda).
  const inbox = inboxDir(config.root);
  const waiting = existsSync(inbox) ? readdirSync(inbox).filter((n) => n.endsWith(".md") && !n.startsWith(".")).length : 0;
  items.push({
    ok: existsSync(inbox) ? true : null,
    name: "Inkorg",
    detail: `${waiting ? `${waiting} ${waiting === 1 ? "agenda väntar" : "agendor väntar"}` : "inga agendor"} · ${tilde(inbox)}${existsSync(inbox) ? "" : " (skapas vid start)"}`,
  });
  for (const m of ["small", "large"] as const) {
    const path = modelPath(m);
    const here = existsSync(path);
    items.push({
      ok: here ? true : m === "large" ? null : false,
      name: `KB-Whisper ${m}`,
      detail: here
        ? tilde(path)
        : `saknas (${MODELS[m].use}, ${MODELS[m].about}): viska installera${m === "large" ? " --large" : ""}`,
    });
  }
  if (ffmpeg && mac) {
    const mics = listMics(ffmpeg);
    const chosen = mics.find((m) => m.index === loadConfig().mic);
    items.push({
      ok: !!chosen,
      name: "Mikrofon",
      detail: chosen ? `[${chosen.index}] ${chosen.name}` : "hittar ingen: viska mikrofoner",
    });
  }
  return items;
}

/** What stops a recording from starting, as short lines. With VISKA_FAKE only transcription is needed. */
export const missing = () =>
  inventory()
    .filter((i) => i.ok === false)
    .filter((i) => !process.env.VISKA_FAKE || i.name.startsWith("whisper") || i.name.startsWith("KB-Whisper"))
    .map((i) => `${i.name}: ${i.detail}`);

export function check(): number {
  console.log();
  for (const i of inventory()) {
    const mark = i.ok === true ? paint("✓", COLORS.ok) : i.ok === false ? paint("✗", COLORS.warn) : dim("○");
    console.log(`  ${mark} ${i.name.padEnd(17)} ${i.ok === true ? dim(i.detail) : i.detail}`);
  }
  console.log();
  const bad = missing().length;
  console.log(bad ? `  ${dim("viska installera fixar det som saknas.")}` : `  ${dim("Allt finns. Starta med viska.")}`);
  console.log();
  return bad ? 1 : 0;
}
