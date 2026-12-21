// What a calendar event is, for Viska: which area (the calendar it is in), internal or external (whether everyone
// else on the invite is one of "us" in that area), and who (a contact whose addresses or domains match). An
// external domain with no contact yet becomes a suggested new contact, unless it is a public mail service.

import { type Area, isOwn } from "../areas.js";
import { type Client, listClients } from "../cards/context.js";
import type { CalEvent } from "./composio.js";

/** Mail services anyone can use: a domain there says nothing about which company someone is from. */
export const PUBLIC_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "hotmail.com",
  "hotmail.se",
  "outlook.com",
  "outlook.se",
  "live.com",
  "live.se",
  "msn.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "yahoo.com",
  "yahoo.se",
  "proton.me",
  "protonmail.com",
  "telia.com",
  "bredband.net",
  "spray.se",
  "passagen.se",
]);

export const domainOf = (email: string) => email.toLowerCase().split("@")[1] ?? "";

export type Classified = {
  event: CalEvent;
  area: Area;
  /** "intern" when everyone else is one of "us" (or there is no one else), else "extern". */
  meetingKind: "intern" | "extern";
  client: Client | null;
  /** When no contact matched: a name and domain to offer as a new contact. */
  suggestion: { name: string; slug: string; domain: string | null; email: string } | null;
};

/** A contact by an attendee's address: the exact address first, then its domain (never a public one). */
export function matchContact(contacts: Client[], email: string): Client | null {
  const e = email.toLowerCase();
  const d = domainOf(e);
  return (
    contacts.find((c) => c.emails.includes(e)) ??
    (PUBLIC_DOMAINS.has(d) ? null : (contacts.find((c) => c.domains.includes(d)) ?? null))
  );
}

/** "exempelel.se" → "Exempelel"; a person's name for a public address. */
function suggest(email: string, name: string | null) {
  const d = domainOf(email);
  if (PUBLIC_DOMAINS.has(d)) {
    const n = name ?? email.split("@")[0] ?? email;
    return { name: n, slug: slugOf(n), domain: null, email };
  }
  const base = d.split(".").slice(0, -1).join(".") || d;
  const n = base.charAt(0).toUpperCase() + base.slice(1);
  return { name: n, slug: slugOf(base), domain: d, email };
}

export const slugOf = (text: string) =>
  text
    .toLowerCase()
    .replace(/å|ä/g, "a")
    .replace(/ö/g, "o")
    .replace(/é/g, "e")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "kontakt";

/** One event, in the area its calendar belongs to. */
export function classify(event: CalEvent, area: Area, contacts: Client[] = listClients(area.contacts)): Classified {
  const others = event.attendees.filter((a) => !isOwn(area, a.email));
  const meetingKind = others.length ? "extern" : "intern";
  const pool = others.length ? others : event.attendees;
  const client = pool.map((a) => matchContact(contacts, a.email)).find(Boolean) ?? null;
  const first = others[0];
  return { event, area, meetingKind, client, suggestion: !client && first ? suggest(first.email, first.name) : null };
}

/** The event to start with: the one going on now (from ten minutes before), else the next within an hour. */
export function current<T extends { event: CalEvent }>(items: T[], now = new Date()): T | null {
  const t = now.getTime();
  const timed = items.filter((i) => !i.event.allDay);
  return (
    timed.find((i) => i.event.start.getTime() - 10 * 60_000 <= t && t < i.event.end.getTime()) ??
    timed.find((i) => i.event.start.getTime() > t && i.event.start.getTime() - t <= 60 * 60_000) ??
    null
  );
}
