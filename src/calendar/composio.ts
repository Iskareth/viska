// The user's calendars, read through Composio's REST API by plain code: it lists today's events and nothing else.
// No AI is involved and nothing is ever written or sent. The API key is the user's own (dashboard.composio.dev) and
// lives in the macOS keychain (`viska nyckel`), or in VISKA_COMPOSIO_KEY for tests.
//   GET  /api/v3.1/connected_accounts?toolkit_slugs=googlecalendar&statuses=ACTIVE
//   POST /api/v3.1/tools/execute/GOOGLECALENDAR_EVENTS_LIST
// /api/v3 is tried when /api/v3.1 answers 404.

import { execFileSync } from "node:child_process";

export const KEYCHAIN_SERVICE = "viska-composio";

/** The API key: the environment first, then the macOS keychain. Null when there is none. */
export function composioKey(): string | null {
  if (process.env.VISKA_COMPOSIO_KEY) return process.env.VISKA_COMPOSIO_KEY;
  if (process.platform !== "darwin") return null;
  try {
    const key = execFileSync("security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return key || null;
  } catch {
    return null;
  }
}

const base = () => (process.env.VISKA_COMPOSIO_URL ?? "https://backend.composio.dev").replace(/\/+$/, "");

/** One request, trying /api/v3.1 and then /api/v3. Errors never include the key. */
async function call(key: string, method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
  let last = "";
  for (const version of ["v3.1", "v3"]) {
    const res = await fetch(`${base()}/api/${version}${path}`, {
      method,
      headers: { "x-api-key": key, "content-type": "application/json", accept: "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 404) {
      last = "404";
      continue;
    }
    const text = await res.text();
    if (res.status === 401 || res.status === 403) throw new Error("Composio tackade nej till nyckeln: viska nyckel");
    if (!res.ok) throw new Error(`Composio svarade ${res.status}`);
    try {
      return JSON.parse(text);
    } catch {
      throw new Error("Composio svarade med något som inte är JSON");
    }
  }
  throw new Error(`Composio hittade inte ${path.split("?")[0]} (${last})`);
}

/** Looks through a response for the first value under `key` that `ok` accepts, however deep it is nested. */
export function findDeep<T>(v: unknown, key: string, ok: (x: unknown) => x is T, depth = 0): T | null {
  if (!v || typeof v !== "object" || depth > 6) return null;
  const o = v as Record<string, unknown>;
  if (key in o && ok(o[key])) return o[key] as T;
  for (const child of Object.values(o)) {
    const hit = findDeep(child, key, ok, depth + 1);
    if (hit !== null) return hit;
  }
  return null;
}

export type CalendarAccount = { id: string; status: string };

/** The Google Calendar accounts connected in the user's Composio. */
export async function listCalendarAccounts(key: string): Promise<CalendarAccount[]> {
  const data = await call(key, "GET", "/connected_accounts?toolkit_slugs=googlecalendar&statuses=ACTIVE");
  const items = findDeep(data, "items", Array.isArray) ?? [];
  return items.flatMap((i) => {
    const o = i as { id?: unknown; status?: unknown; toolkit?: { slug?: unknown } };
    if (typeof o.id !== "string") return [];
    if (o.toolkit?.slug && o.toolkit.slug !== "googlecalendar") return [];
    return [{ id: o.id, status: typeof o.status === "string" ? o.status : "" }];
  });
}

export type CalEvent = {
  id: string;
  title: string;
  start: Date;
  end: Date;
  allDay: boolean;
  /** Everyone else invited: not the user himself, not rooms or other resources. */
  attendees: { email: string; name: string | null }[];
  /** The calendar's own address (the account's email). */
  calendar: string | null;
  /** A video link, if there is one. */
  link: string | null;
  /** The Composio account it came from. */
  account: string;
};

/** "2026-12-17T00:00:00+01:00": a local time with its offset, as the Calendar API wants. */
export function localStamp(d: Date): string {
  const p = (n: number) => String(Math.abs(n)).padStart(2, "0");
  const off = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}${off >= 0 ? "+" : "-"}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`;
}

type RawEvent = {
  id?: string;
  status?: string;
  summary?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  attendees?: { email?: string; displayName?: string; self?: boolean; resource?: boolean }[];
  hangoutLink?: string;
  location?: string;
  conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] };
};

/** A Calendar API event as Viska needs it, or null for cancelled ones and ones without a time. */
export function normalizeEvent(e: RawEvent, account: string, calendar: string | null): CalEvent | null {
  if (e.status === "cancelled") return null;
  const s = e.start?.dateTime ?? e.start?.date;
  const en = e.end?.dateTime ?? e.end?.date ?? s;
  if (!s || !en) return null;
  const allDay = !e.start?.dateTime;
  const video = e.hangoutLink ?? e.conferenceData?.entryPoints?.find((p) => p.entryPointType === "video")?.uri ?? null;
  const locLink = e.location?.match(/https?:\/\/\S+/)?.[0] ?? null;
  return {
    id: e.id ?? `${account}-${s}`,
    title: (e.summary ?? "(utan titel)").trim(),
    start: new Date(allDay ? `${s}T00:00:00` : s),
    end: new Date(allDay ? `${en}T00:00:00` : en),
    allDay,
    attendees: (e.attendees ?? [])
      .filter((a) => a.email && !a.self && !a.resource)
      .map((a) => ({ email: (a.email as string).toLowerCase(), name: a.displayName ?? null })),
    calendar,
    link: video ?? locLink,
    account,
  };
}

/** Today's events in one connected calendar, in order. */
export async function eventsToday(key: string, account: string, now = new Date()): Promise<{ calendar: string | null; events: CalEvent[] }> {
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const to = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const data = await call(key, "POST", "/tools/execute/GOOGLECALENDAR_EVENTS_LIST", {
    connected_account_id: account,
    arguments: { calendarId: "primary", timeMin: localStamp(from), timeMax: localStamp(to), singleEvents: true, orderBy: "startTime", maxResults: 50 },
  });
  const o = data as { successful?: boolean; error?: unknown };
  if (o && o.successful === false) throw new Error(`Kalendern gick inte att läsa: ${String(o.error ?? "okänt fel").slice(0, 120)}`);
  const items = (findDeep(data, "items", Array.isArray) ?? []) as RawEvent[];
  const calendar = findDeep(data, "summary", (x): x is string => typeof x === "string" && x.includes("@"));
  return {
    calendar,
    events: items.flatMap((e) => normalizeEvent(e, account, calendar) ?? []).sort((a, b) => a.start.getTime() - b.start.getTime()),
  };
}
