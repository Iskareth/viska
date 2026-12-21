// The prep chat, right before a meeting. Viska has written the brief (when there is a contact); now the user asks or
// adds things in his own words, typed or spoken (tab), and Claude answers from the same material as the brief,
// with the same read-only tools and nothing more. An empty ↵ starts the recording, esc quits. What was said goes
// to the live cards along with the brief, and into the meeting's folder (förberedelse.md).
//
//   Fråga eller lägg till något inför mötet, eller ↵ för att spela in.
//   tab prata in · esc avsluta
//   › Vad lovade vi om bilavgiften sist?
//   │ Att den ska kunna sättas per område. Inget datum sades.
//   › Påminn mig att fråga om prislistan
//   │ Noterat (fråga): prislistan.
//   ›

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Area, areaBackground, KINDS } from "../areas.js";
import { type Asker, ClaudeSession } from "../cards/claude.js";
import { type Client, fill } from "../cards/context.js";
import { briefDir, historyText, type PastMeeting } from "../cards/history.js";
import type { Dictator } from "../start/dictate.js";
import { type LineIO, readLine, terminalIO } from "../start/input.js";
import { renderMarkdown } from "../ui/markdown.js";
import { COLORS, dim, paint, soft } from "../ui/term.js";
import { readOnlyTools } from "./prep.js";
import { user } from "../user.js";

export type Turn = { who: "Du" | "Claude"; text: string };

export type ChatContext = {
  area: Area;
  areas: Area[];
  client: Client | null;
  /** Earlier meetings with the contact (empty without one). */
  meetings: PastMeeting[];
  /** Today's brief, when one was written. */
  brief: string | null;
  /** The user's agenda, as agendaPrompt() writes it. */
  agenda?: string | null;
  focus: string | null;
  meetingKind: "intern" | "extern" | null;
};

export const chatModel = () => process.env.VISKA_CHAT_MODEL ?? "sonnet";

/** The chat's system prompt: this area and this contact only, like the brief. */
export function chatPrompt(c: ChatContext, now = new Date()): string {
  const rules = KINDS[c.area.kind];
  return fill("samtal.md", {
    datum: now.toLocaleDateString("sv-SE"),
    roll: rules.role,
    möte: c.meetingKind === "extern" ? "external" : c.meetingKind === "intern" ? "internal" : "internal or external, not said",
    källor:
      rules.briefTools.length && rules.briefSources
        ? `If you have these tools, use them when a question needs them, read-only:\n${rules.briefSources}\nIf a tool isn't there or is refused, say so in a few words and answer from the material below.`
        : "You have no tools: use only what is below.",
    fokus: c.focus || "Inget sagt.",
    agenda: c.agenda || "Ingen agenda.",
    brief: c.brief ?? "Ingen inför-brief.",
    bakgrund: areaBackground(c.area, c.areas),
    kund: c.client ? readFileSync(c.client.path, "utf8").trim() : "Ingen kontakt vald. Anta ingenting om dem: fråga hellre.",
    historik: c.client ? historyText(c.meetings, 60_000).text : "Ingen kontakt vald.",
  });
}

/** Where the chat's prompt goes: the contact's folder, or the area's. Never the repo. */
export const chatDir = (c: Pick<ChatContext, "area" | "client">) => (c.client ? briefDir(c.area.contacts, c.client) : c.area.dir);

/** The Claude process for the chat: warm for the whole chat, with the area's read-only tools. */
export function chatSession(bin: string, c: ChatContext, log: string, now = new Date()): ClaudeSession {
  const dir = chatDir(c);
  mkdirSync(dir, { recursive: true });
  const promptFile = join(dir, ".samtal-underlag.md");
  writeFileSync(promptFile, chatPrompt(c, now));
  return new ClaudeSession(bin, { model: chatModel(), promptFile, cwd: dir, log, tools: readOnlyTools(c.area), effort: null });
}

/** The conversation as markdown, for the cards and the meeting's folder. */
export function chatText(turns: Turn[]): string {
  if (!turns.length) return "";
  return `## Samtal före mötet\n\n${turns.map((t) => `**${t.who === "Du" ? user().förnamn : t.who}:** ${t.text.trim()}`).join("\n\n")}`;
}

/** What the cards get as "inför": the brief and the chat, whichever there is. */
export function forCards(brief: string | null, turns: Turn[]): string | null {
  const parts = [brief?.trim(), chatText(turns)].filter(Boolean);
  return parts.length ? parts.join("\n\n") : null;
}

export type ChatOptions = {
  dictation?: Dictator | null;
  io?: LineIO;
  /** Claude: started by the caller (so it can warm up while the brief is read), or a stand-in in tests. */
  session: Asker;
};

/** The chat until an empty ↵ (the turns) or esc (null). Stops the session either way. */
export async function prepChat(opts: ChatOptions): Promise<Turn[] | null> {
  const io = opts.io ?? terminalIO;
  const say = (line = "") => io.write(`  ${line}\n`);
  const talk = !!opts.dictation && !opts.dictation.missing();
  const turns: Turn[] = [];
  say(soft("Fråga eller lägg till något inför mötet, eller ↵ för att spela in."));
  say(dim(`${talk ? "tab prata in · " : ""}esc avsluta`));
  try {
    for (;;) {
      const text = await readLine(`  ${paint("›", COLORS.ok)} `, { dictation: opts.dictation ?? null, io });
      if (text === null) return null;
      if (!text) return turns;
      turns.push({ who: "Du", text });
      const t0 = Date.now();
      const tick = () => io.write(`\r\x1b[K  ${dim(`Claude läser… ${Math.round((Date.now() - t0) / 1000)} s`)}`);
      tick();
      const ticker = setInterval(tick, 500);
      const release = io.hold?.() ?? (() => {});
      try {
        const answer = (await opts.session.ask(text)).trim();
        io.write("\r\x1b[K");
        for (const line of renderMarkdown(answer || "(inget svar)", io.cols() - 6)) say(`${paint("│", COLORS.ok)} ${line}`);
        turns.push({ who: "Claude", text: answer });
      } catch (e) {
        io.write("\r\x1b[K");
        say(paint(`✗ Claude: ${(e as Error).message}`, COLORS.warn));
        say(dim("↵ spelar in ändå, esc avslutar."));
      } finally {
        clearInterval(ticker);
        release();
      }
    }
  } finally {
    await opts.session.stop();
  }
}
