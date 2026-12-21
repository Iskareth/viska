// The dictated start: the user says what the meeting is ("Mötet med Exempel El nu om bilavgiften, se till att jag har
// koll på vad vi lovade") and one Claude run with no tools turns it into an area, a contact, internal or external,
// a calendar event and a focus. It is told only the names: areas, contact names and today's events, never what
// any file says.

import type { Area } from "../areas.js";
import type { Classified } from "../calendar/classify.js";
import { type Client, fill, listClients } from "../cards/context.js";
import { claudeOnce } from "../prep/once.js";

export type Intent = {
  area: string;
  contact: string | null;
  newContact: string | null;
  meetingKind: "intern" | "extern" | null;
  event: string | null;
  focus: string | null;
  prepare: boolean;
};

const hhmm = (d: Date) => d.toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" });

export function intentPrompt(text: string, areas: Area[], today: Classified[], now = new Date()): string {
  const events = today.length
    ? today
        .map(
          (m) =>
            `- id: ${m.event.id}; ${hhmm(m.event.start)}–${hhmm(m.event.end)}; "${m.event.title}"; area: ${m.area.id}; ${m.meetingKind}; contact: ${m.client?.slug ?? "none"}`,
        )
        .join("\n")
    : "(no calendar)";
  const list = areas
    .map((a) => {
      const contacts = listClients(a.contacts).map((c: Client) => `${c.slug} (${c.name})`);
      return `- ${a.id} (${a.name}, kind ${a.kind}): ${contacts.length ? contacts.join(", ") : "no contacts yet"}`;
    })
    .join("\n");
  return fill("intent.md", {
    text,
    nu: `${now.toLocaleDateString("sv-SE")} ${hhmm(now)}`,
    events,
    areas: list,
  });
}

const str = (v: unknown) => (typeof v === "string" && v.trim() && v.trim().toLowerCase() !== "null" ? v.trim() : null);

/** Claude's answer, checked against what exists: an unknown area gives null; an unknown contact becomes a new one. */
export function parseIntent(reply: string, areas: Area[], today: Classified[]): Intent | null {
  const from = reply.indexOf("{");
  const to = reply.lastIndexOf("}");
  if (from < 0 || to <= from) return null;
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(reply.slice(from, to + 1));
  } catch {
    return null;
  }
  const event = str(d.event);
  const ev = event ? today.find((m) => m.event.id === event) : undefined;
  const areaId = str(d.area) ?? ev?.area.id ?? null;
  const area = areas.find((a) => a.id === areaId);
  if (!area) return null;
  const slug = str(d.contact);
  const known = slug ? listClients(area.contacts).find((c) => c.slug === slug) : undefined;
  const kind = str(d.meetingKind);
  return {
    area: area.id,
    contact: known?.slug ?? null,
    newContact: known ? null : (str(d.newContact) ?? (slug && !known ? slug : null)),
    meetingKind: kind === "intern" || kind === "extern" ? kind : null,
    event: ev ? ev.event.id : null,
    focus: str(d.focus),
    prepare: d.prepare !== false,
  };
}

/** One run, Haiku, no tools and no MCP servers. */
export async function askIntent(bin: string, text: string, areas: Area[], today: Classified[], cwd: string): Promise<Intent | null> {
  const model = process.env.VISKA_START_MODEL ?? "haiku";
  const { result } = await claudeOnce(bin, ["--model", model, "--tools", "", "--strict-mcp-config"], intentPrompt(text, areas, today), cwd, 60_000);
  return parseIntent(result, areas, today);
}
