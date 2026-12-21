// `viska`: the splash, the start screen (today's meetings, and what the user says the meeting is: src/start), prep
// (the brief, then the prep chat that ends in ↵ to record), a reminder to tell the others, then the meeting is
// recorded until q, with cards from Claude along the way. Every text line takes speech too (tab).
// Afterwards the clean pass with KB-Whisper large, when it's installed, and the follow-up. Everything happens
// in the meeting's area: its folder, its contact, its rules.

import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { addItem, type Agenda, AGENDA_LABEL, agendaPrompt, emptyAgenda, findAgenda, inboxDir, markDone, notesFromChat } from "../agenda/agenda.js";
import { KINDS } from "../areas.js";
import { Cards } from "../cards/cards.js";
import { ClaudeSession } from "../cards/claude.js";
import { intro, writePrompt } from "../cards/context.js";
import { briefStillValid, historyText, latestBrief, meetingsWith } from "../cards/history.js";
import { HOME, loadConfig, modelPath } from "../config.js";
import { cleanPass } from "../meeting/after.js";
import { Meeting } from "../meeting/session.js";
import { clock, merge } from "../meeting/transcript.js";
import { chatSession, chatText, forCards, prepChat, type Turn } from "../prep/chat.js";
import { findAppRepo, Prototype } from "../proto/prototype.js";
import { macDictation } from "../start/dictate.js";
import { chooseStart } from "../start/start.js";
import { find } from "../tools.js";
import { Transcriber } from "../transcribe/server.js";
import { renderLive } from "../ui/live.js";
import { renderMarkdown } from "../ui/markdown.js";
import { bold, COLORS, dim, keys, paint, screen, soft, tilde, waitKey, wrap } from "../ui/term.js";
import { afterMeeting } from "./after.js";
import { missing } from "./check.js";
import { contextLines, prepare, showContext } from "./prepare.js";

const say = (line = "") => process.stdout.write(`  ${line}\n`);

/** The agenda before the meeting: where it came from, then one line per item, musts marked. */
export function agendaLines(a: Agenda, cols: number, from: string | null): string[] {
  const musts = a.items.filter((i) => i.must).length;
  const head = `${bold("Agenda")} ${dim(`${a.items.length} punkter${musts ? `, ${musts} måste` : ""}${from ? ` · ${from}` : ""}`)}`;
  const items = a.items.flatMap((i) =>
    wrap(`${AGENDA_LABEL[i.kind]}: ${i.text}`, Math.max(20, cols - 8)).map((t, n) => `${n ? " " : i.must ? paint("!", COLORS.warn) : dim("·")} ${t}`),
  );
  return [head, ...(a.goal ? [dim(`Mål: ${a.goal}`)] : []), ...items];
}

export type RecordOptions = {
  /** --kund: the contact's file name or the start of its name. */
  client?: string;
  /** --område: the area to look in, or to start in. */
  area?: string;
  /** False with --inga-kort. */
  cards: boolean;
  /** False with --inget-efter: no plan and no handover when the meeting ends. */
  followUp?: boolean;
  /** viska spela-in: no start screen and no prep; records in the first area (or --område) at once. */
  direct?: boolean;
};

export async function record(opts: RecordOptions = { cards: true, followUp: true }): Promise<number> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    say("viska behöver en terminal för att spela in.");
    return 1;
  }
  const config = loadConfig();
  const useCards = opts.cards && config.cards;
  const claudeBin = useCards ? find("claude") : null;
  // Talking instead of typing, on the start screen and in the prep chat. Its whisper-server starts at the first
  // tab and stops before the meeting starts its own.
  mkdirSync(HOME, { recursive: true });
  const dictation = opts.direct ? null : macDictation(config, join(HOME, "diktering.log"));
  // The area and the contact are chosen even without cards: they tag the meeting, so it counts in that
  // contact's history.
  const start = await chooseStart(config, {
    claudeBin,
    direct: !!opts.direct,
    dictation,
    ...(opts.client ? { client: opts.client } : {}),
    ...(opts.area ? { area: opts.area } : {}),
  });
  if (!start) {
    await dictation?.close();
    return opts.client || opts.area ? 1 : 0;
  }
  const { area, areas, client } = start;
  const cardsHere = !!(useCards && claudeBin && area.cards !== false);
  if (useCards && !claudeBin) say(dim("Inga kort det här mötet: Claude Code saknas (viska kolla)."));
  const reminder = () => {
    say(soft("Säg till att samtalet spelas in."));
    say(dim("Med hörlurar blir texten renast."));
  };
  const cols = () => process.stdout.columns || 80;
  // The agenda: what another Claude put in ~/Viska/inkorg for this meeting (this area, this contact, today).
  const inbox = inboxDir(config.root);
  mkdirSync(inbox, { recursive: true });
  let agenda: Agenda | null = findAgenda(inbox, area, client);
  const inboxFile = agenda?.file ?? null;
  if (agenda) {
    say();
    for (const line of agendaLines(agenda, cols(), inboxFile ? tilde(inboxFile) : null)) say(line);
  }
  // Prep: the brief (with a contact), shown here, then the chat; an empty ↵ in the chat records.
  let chat: Turn[] = [];
  if (start.prepare && claudeBin) {
    if (client) {
      say();
      await prepare(claudeBin, area, areas, client, start.focus, agenda ? agendaPrompt(agenda) : null);
    }
    const past = client ? meetingsWith(area.meetings, client) : [];
    const latest = client ? latestBrief(area.contacts, client) : null;
    const brief = latest && briefStillValid(latest, past) ? latest : null;
    // Claude for the chat starts now, so it is warm (and has its tools) by the first question.
    const session = chatSession(
      claudeBin,
      {
        area,
        areas,
        client,
        meetings: past,
        brief: brief?.text ?? null,
        agenda: agenda ? agendaPrompt(agenda) : null,
        focus: start.focus,
        meetingKind: start.meetingKind,
      },
      join(HOME, "samtal.log"),
    );
    session.start();
    if (brief) {
      say();
      // The refused tools are already listed under the brief's progress line.
      const text = brief.text.replace(/\n*_Nekades under förberedelsen:[^\n]*\s*$/, "");
      for (const line of renderMarkdown(text, cols() - 4)) say(line);
      say(dim(`Hela: ${tilde(brief.path)}`));
    }
    if (client) {
      say();
      showContext("Underlag", contextLines(area, client));
    }
    say();
    reminder();
    say();
    const turns = await prepChat({ dictation, session });
    if (turns === null) {
      await dictation?.close();
      return 0;
    }
    chat = turns;
    // What Claude noted ("Noterat (fråga): …") joins the agenda the cards follow.
    const noted = notesFromChat(chat.filter((t) => t.who === "Claude").map((t) => t.text));
    if (noted.length) {
      const before = agenda?.items.length ?? 0;
      let a = agenda ?? emptyAgenda(client?.name ?? start.event ?? "Mötet");
      for (const n of noted) a = addItem(a, n.kind, n.text);
      agenda = a;
      const added = a.items.length - before;
      if (added) say(`${paint("✓", COLORS.ok)} Agendan: ${added} ${added === 1 ? "ny punkt" : "nya punkter"}, ${a.items.length} i allt`);
    }
  } else {
    if (client && claudeBin) {
      say();
      showContext("Underlag", contextLines(area, client));
    }
    say();
    reminder();
    say(`${paint("↵", COLORS.ok)} spela in   ${dim("q")} avsluta`);
    if ((await waitKey(["enter", "q"])) !== "enter") {
      await dictation?.close();
      return 0;
    }
  }
  await dictation?.close();

  const problems = missing();
  if (problems.length) {
    say();
    for (const p of problems) say(paint(`✗ ${p}`, COLORS.warn));
    say(dim("viska kolla visar allt, viska installera fixar det mesta."));
    return 1;
  }

  const tools = { ffmpeg: find("ffmpeg") as string, audiotee: find("audiotee") as string };
  say(dim("Startar KB-Whisper…"));
  // The server starts before the meeting's folder exists, so it logs in the folder above.
  mkdirSync(area.meetings, { recursive: true });
  const meetingTranscriber = new Transcriber(
    find("whisper-server") as string,
    modelPath("small"),
    join(area.meetings, "whisper-server.log"),
    config.vocabulary,
  );
  try {
    await meetingTranscriber.start();
  } catch (e) {
    say(paint(`✗ ${(e as Error).message}`, COLORS.warn));
    return 1;
  }

  const meeting = new Meeting({
    meetingsDir: area.meetings,
    mic: config.mic,
    tools,
    transcriber: meetingTranscriber,
    area: area.id,
    ...(client ? { client: { name: client.name, slug: client.slug } } : {}),
    meetingKind: start.meetingKind,
    focus: start.focus,
    event: start.event,
  });
  meeting.agenda = agenda;
  meeting.start();
  if (chat.length) writeFileSync(join(meeting.dir, "förberedelse.md"), `# Förberedelse\n\n${chatText(chat)}\n`);
  // The inbox file moves into the meeting, so the inbox only holds what's still to come.
  if (inboxFile)
    try {
      renameSync(inboxFile, join(meeting.dir, "agenda-från-inkorgen.md"));
    } catch {}
  // When the meeting is planned to end, for the agenda's warning: the calendar, else the agenda's own length.
  const planned = start.ends ? (start.ends.getTime() - meeting.startedAt.getTime()) / 1000 : null;
  const endsAt = planned && planned > 120 ? planned : agenda?.minutes ? agenda.minutes * 60 : null;

  // The cards: one Claude Code process for the meeting, told about this area and this contact only: the area's
  // background, the contact file, the user's focus, today's brief if no meeting has come since, and every earlier
  // meeting with them.
  let cards: Cards | null = null;
  let claude: ClaudeSession | null = null;
  if (cardsHere && claudeBin) {
    const past = client ? meetingsWith(area.meetings, client, meeting.dir) : [];
    const brief = client ? latestBrief(area.contacts, client) : null;
    claude = new ClaudeSession(claudeBin, {
      model: process.env.VISKA_CARDS_MODEL ?? "haiku",
      promptFile: writePrompt(meeting.dir, {
        area,
        areas,
        client,
        meetingKind: start.meetingKind,
        focus: start.focus,
        brief: forCards(brief && briefStillValid(brief, past) ? brief.text : null, chat),
        agenda: agenda ? agendaPrompt(agenda) : null,
        history: client ? historyText(past).text : null,
      }),
      cwd: meeting.dir,
      log: meeting.log,
    });
    claude.start();
    cards = new Cards(claude, { agenda, endsAt });
    meeting.cards = cards.all;
    void cards.begin(intro(client, meeting.startedAt, start.focus));
  }
  let saved = 0;
  const ticked = () => agenda?.items.filter((i) => i.done).length ?? 0;
  let savedTicks = ticked();
  const askTimer = setInterval(() => {
    cards?.tick(meeting.elapsed, meeting.lines).then(() => {
      if ((cards && cards.all.length !== saved) || ticked() !== savedTicks) {
        saved = cards?.all.length ?? 0;
        savedTicks = ticked();
        meeting.touch();
      }
    });
  }, 1000);
  let why = false;
  let agendaList = false;

  // A prototype (p): the user types a few words, or none, and it is built in the app repo while the call goes on.
  let proto: Prototype | null = null;
  let input: string | null = null;
  const prototypes = KINDS[area.kind].prototypes;
  const startPrototype = (idea: string) => {
    const repo = findAppRepo(config.appRepo, homedir());
    if (!repo || !claudeBin) {
      note(repo ? "Prototyp: Claude Code saknas" : "Prototyp: hittar inte app-repot (viska kolla)", 4000);
      return;
    }
    const recent = merge(meeting.lines.filter((l) => l.end > meeting.elapsed - 180));
    proto = new Prototype(
      {
        idea,
        clientSlug: client?.slug ?? null,
        clientText: client ? readFileSync(client.path, "utf8") : "Ingen kontaktfil.",
        conversation: recent.map((l) => `${l.who}: ${l.text}`).join("\n"),
      },
      {
        repo,
        base: config.protoBase,
        root: join(area.dir, "prototyper"),
        claude: claudeBin,
        model: process.env.VISKA_PROTO_MODEL ?? "sonnet",
        log: (line) => appendFileSync(meeting.log, `prototyp ${line}\n`),
      },
    );
    const p = proto;
    meeting.prototypes.push(p.record);
    void p.build().then(() => {
      meeting.prototypes[meeting.prototypes.length - 1] = p.record;
      meeting.touch();
    });
  };

  let notice: string | null = null;
  let noticeUntil = 0;
  let quitArmed = 0;
  const note = (text: string, ms = 2500) => {
    notice = text;
    noticeUntil = Date.now() + ms;
  };
  const draw = () => {
    if (notice && Date.now() > noticeUntil) notice = null;
    screen.draw(
      renderLive(
        {
          elapsed: meeting.elapsed,
          levels: meeting.levels,
          lines: meeting.lines,
          waiting: meeting.waiting,
          problems: [...meeting.problems, ...(cards?.problem(meeting.elapsed) ? [cards.problem(meeting.elapsed) as string] : [])],
          notice,
          cards: cards ? { shown: cards.shown, why } : null,
          protoKey: prototypes,
          agenda: agenda?.items.length ? { agenda, list: agendaList } : null,
          proto: proto
            ? { state: proto.state, text: proto.message, url: proto.url, seconds: (Date.now() - proto.startedAt) / 1000 }
            : null,
          input,
        },
        process.stdout.columns || 80,
        process.stdout.rows || 24,
      ),
    );
  };

  screen.enter();
  const timer = setInterval(draw, 100);
  await new Promise<void>((done) => {
    const stopKeys = keys((k) => {
      if (k === "\x03") {
        stopKeys();
        return done();
      }
      // Typing what to prototype: every key goes to the text until ↵ or esc.
      if (input !== null) {
        if (k === "\r" || k === "\n") {
          const idea = input.trim();
          input = null;
          startPrototype(idea);
        } else if (k === "\x1b") input = null;
        else if (k === "\x7f" || k === "\b") input = [...input].slice(0, -1).join("");
        else if (!/[\x00-\x1f]/.test(k)) input += k;
        return;
      }
      if (cards && prototypes && k.toLowerCase() === "p") {
        if (proto && proto.state !== "klar" && proto.state !== "fel") note("En prototyp byggs redan", 3000);
        else input = "";
        return;
      }
      if (agenda?.items.length && k.toLowerCase() === "a") {
        agendaList = !agendaList;
        return;
      }
      // With the whole agenda shown, a digit ticks an item off by hand (or back on).
      if (agenda && agendaList && /^[1-9]$/.test(k)) {
        const item = agenda.items[Number(k) - 1];
        if (item) {
          if (item.done) {
            item.done = false;
            delete item.doneAt;
          } else markDone(agenda, [item.id], meeting.elapsed);
          savedTicks = ticked();
          meeting.touch();
        }
        return;
      }
      if (k.toLowerCase() === "m") {
        meeting.mark();
        note(`★ markerat ${clock(meeting.elapsed)}`);
      }
      if (cards && k.toLowerCase() === "x") {
        cards.dismiss();
        why = false;
      }
      if (cards && k.toLowerCase() === "d") why = !why;
      if (k.toLowerCase() === "q") {
        if (Date.now() - quitArmed < 3000) {
          stopKeys();
          return done();
        }
        quitArmed = Date.now();
        note("Tryck q igen för att avsluta", 3000);
      }
    });
  });
  clearInterval(timer);
  clearInterval(askTimer);
  screen.leave();

  say(dim("Sparar…"));
  (proto as Prototype | null)?.stop();
  await claude?.stop();
  await meeting.stop();
  await meetingTranscriber.stop();
  say(`${paint("✓", COLORS.ok)} Sparat: ${tilde(meeting.dir)}  ${dim(`(${clock(meeting.elapsed)})`)}`);
  if (cards?.all.length) say(`${paint("✓", COLORS.ok)} ${bold(String(cards.all.length))} kort, sist i transkriptet`);
  for (const p of meeting.prototypes)
    say(
      p.state === "klar"
        ? `${paint("✓", COLORS.ok)} Prototyp: ${tilde(p.dir)} ${dim(`(gren ${p.branch}; visa igen: pnpm exec vite i mappen, /proto/${p.slug})`)}`
        : paint(`✗ Prototyp ${p.slug}: ${p.message}`, COLORS.warn),
    );

  const large = modelPath("large");
  const cli = find("whisper-cli");
  // Then the follow-up: a plan from Claude, the checklist, and Claude Code with the user (commands/after.ts).
  const followUp = async () => {
    if (opts.followUp === false || !claudeBin || meeting.lines.length < 3) return 0;
    say();
    return afterMeeting(meeting.dir, config);
  };
  if (!cli || !existsSync(large)) {
    say(dim("Ingen renskrivning: KB-Whisper large saknas (viska installera --large)."));
    say(`${paint("✓", COLORS.ok)} Transkript: ${tilde(join(meeting.dir, "transkript.md"))}`);
    return followUp();
  }
  try {
    let last = -1;
    const file = await cleanPass(meeting.dir, cli, large, config.vocabulary, (pct) => {
      const p = Math.floor(pct);
      if (p !== last) process.stdout.write(`\r  ${dim(`Renskriver med KB-Whisper large… ${p} %`)}\x1b[K`);
      last = p;
    });
    process.stdout.write("\r\x1b[K");
    say(`${paint("✓", COLORS.ok)} Transkript: ${tilde(file)}`);
  } catch (e) {
    process.stdout.write("\r\x1b[K");
    say(paint(`✗ Renskrivningen: ${(e as Error).message}`, COLORS.warn));
    say(`${dim("Texten från mötet finns kvar:")} ${tilde(join(meeting.dir, "transkript.md"))}`);
  }
  return followUp();
}
