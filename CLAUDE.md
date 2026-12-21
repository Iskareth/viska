# Viska: rules for working in this repo

Viska is a meeting assistant in the terminal, made by Isak Carlsson. Read README.md first: it has what Viska does and how.

## Commands

```bash
npm install
npm run dev              # run from source (tsx)
npm run build && npm start
npm run typecheck
npm test                 # node:test via tsx: audio, transcript clean-up, cards, areas, calendar, start, live view
npm run preview          # render preview/viska-splash.mp4 of the startup animation
npm run wordmark         # rebuild src/splash/mark.ts and docs/viska-mark.jpg (needs Jost, see the script)
```

Try a whole meeting without a Mac or a call: `VISKA_FAKE=<folder with du.wav and kund.wav>` plays those as the
two tracks (`VISKA_FAKE_SPEED` to go faster). `VISKA_WHISPER_SERVER`, `VISKA_WHISPER_CLI`, `VISKA_MODEL_SMALL`,
`VISKA_MODEL_LARGE` and `VISKA_HOME` point at other binaries, models and settings. `VISKA_CLAUDE=test/fake-claude.mjs`
stands in for Claude Code (no subscription needed); `VISKA_CARDS_MODEL` and `VISKA_PREP_MODEL` pick other models
for the cards (Haiku) and for the work before and after a meeting (Opus); `VISKA_HANDOVER_MODEL` for the handover,
`VISKA_PROTO_MODEL` for prototypes (Sonnet, for speed), `VISKA_START_MODEL` for reading the start line (Haiku),
`VISKA_CHAT_MODEL` for the prep chat (Sonnet), `VISKA_DICTATION_MODEL` (`small` or `large`) for talking instead of
typing. `test/fake-whisper-server.mjs` stands in for whisper-server (`VISKA_WHISPER_SERVER`).
`VISKA_COMPOSIO_KEY` is the Composio key (otherwise the macOS keychain, service `viska-composio`) and
`VISKA_COMPOSIO_URL` points the calendar at another server (the tests run a stand-in).

## Layout

- `src/areas.ts`: the areas (Kunder, Privat, Jobb), their folders, and `KINDS`, the one table of what
  differs per kind (the cards' role, actions after a meeting, email, handover rules, brief tools, prototypes)
- `src/calendar/`: today's events from Composio, read only (`composio.ts`); internal or external, and which
  contact (`classify.ts`)
- `src/start/`: the start screen: today's meetings, one line typed or spoken, Claude's reading of it (`intent.ts`,
  no tools), the correction keys (`start.ts`), the line input (`input.ts`: tab talks instead of typing) and the
  dictation behind it (`dictate.ts`: the mic through ffmpeg, KB-Whisper through whisper-server on 127.0.0.1)
- `src/agenda/`: the meeting's agenda (Ta upp, Visa, Fråga, Beslut; musts): parsed from markdown that any Claude
  writes into `~/Viska/inkorg/`, matched to one area and one contact, ticked off by the cards
- `src/audio/`: PCM helpers, WAV writer, the pause-based segmenter (`vad.ts`), the two sources (ffmpeg, audiotee)
- `src/transcribe/`: whisper-server for live text, whisper-cli for the clean pass
- `src/meeting/`: one meeting (`session.ts`), the transcript model with echo and clean-up rules, the pass after
- `src/cards/`: the live cards: one `claude -p` session per meeting (`claude.ts`), when to ask and which cards
  to show (`cards.ts`), what the cards are told (`context.ts`, with the prompts and the catalog in `context/`), a
  client's earlier meetings and briefs (`history.ts`)
- `src/prep/`: before a meeting: summaries and the brief, each one `claude -p` run (`once.ts`); read-only rules;
  the prep chat after the brief (`chat.ts`), which ends in ↵ to record
- `src/after/`: after a meeting: the plan (`plan.ts`, no tools), the checklist and the handover to Claude Code
  (`handover.ts`)
- `src/proto/`: a prototype during a call: a worktree of the app repo, Claude Code writing one page, the dev
  server (`prototype.ts`)
- `src/ui/`: terminal helpers, the live view and markdown as terminal lines (`markdown.ts`); `src/splash/`: the startup animation (`mark.ts`, generated: the
  mark as pixels; `scene.ts`: a frame at a time, pure; `play.ts`: drawing it)
- `src/commands/`: record (default), kolla, installera, mikrofoner, nyckel, kalender, renskriv, förbered,
  importera, efter, prototyp
- `src/repo.ts`: files in `context/` (prompts, rules, the catalog)

## Rules

1. **Readable in a meeting.** Anything shown while a call is running is one short line, answer first, Swedish.
   No walls of text, no motion except to mark something new.
2. **The splash works in every terminal and asks nothing.** Plain text and colour (block characters ▌ ▘ ▖), no
   images, no queries to the terminal, so Terminal.app shows the same as iTerm2 and nothing prompts. `scene.ts` is
   pure; the terminal and the preview video (`npm run preview`) draw the same cells.
3. **The mark is light on a dark terminal.** "viska" in Jost Black, drawn with vertical stripes, twice: a copy up
   and to the right, the original in front. In the picture (`docs/viska-mark.jpg`) the copy shows through, with
   blur, glow and grain. In the terminal the original is even white, with no dim pixels along its edges (they read
   as a dark outline), and the copy is soft grey behind it. `scripts/make-wordmark.py` makes both; don't edit
   `mark.ts`. The rest of the UI is crisp terminal text; its few accents are the named colours in `color.ts`.
4. **No client data in the repo.** Recordings, transcripts, summaries and contact files live outside it
   (`~/Viska/<område>/möten/`, `~/Viska/<område>/kontakter/`). The audio never leaves the machine: whisper.cpp
   runs on 127.0.0.1. The cards send the conversation's text to Claude on the user's own subscription, with only the
   chosen contact's file: never another contact's details, prices, påslag or kalkyler. A meeting belongs to a
   contact only through its area's folder and its `möte.json`; `test/history.test.ts` checks that no other
   contact's meeting comes along. `context/kunder.md` is a template for the business's own offer, nothing about any client.
   Talking instead of typing stays on the Mac too: the mic goes to whisper-server on 127.0.0.1, only the text
   goes on. `~/Viska/inkorg/` is the one folder other Claude sessions may write to (agendas); an agenda reaches
   only the meeting whose area and contact it names (`test/agenda.test.ts`).
   Areas never mix: nothing from one area reaches another's cards, brief or handover, except Privat's `om.md`
   (the user's profile) in a Jobb area; client work and an employer never meet. `test/history.test.ts` ("isolation")
   and `test/cards.test.ts` check it. The start line sends Claude contact names and slugs only. The prep chat
   gets what the brief gets, one area and one contact (`test/talk.test.ts` checks it).
5. **Few dependencies.** Ask before adding one. Nothing at runtime for the splash.
6. **Commits are traceable.** Conventional Commits (`feat:`, `fix:`, `docs:`…), and when the work comes from a
   Linear issue or a client request, trailers that say so:

   ```
   feat: live cards for questions to ask

   Refs: VIS-42
   Requested-by: Isak, 2026-12-16
   ```
7. **Unattended Claude only reads.** Anything Viska runs without the user watching has no tools at all (summaries,
   the plan after a meeting) or runs in `dontAsk` with read tools allowed by name and every writing, sending or
   executing tool refused (the brief in `viska förbered`). Claude writes no files itself there: Viska saves its
   answer. The prep chat runs in front of the user but under the brief's rules all the same: read tools by name in
   `dontAsk`, everything that writes, sends or runs refused. Never `--dangerously-skip-permissions`, never `--bare`. Two exceptions, each fenced:
   - a prototype (`src/proto`) writes code unattended, but only in its own throwaway worktree, only under
     `src/web/proto/`, with two checks as its only commands, no network and no MCP servers; its branch is
     never pushed;
   - the handover after a meeting acts, but interactively, in front of the user, asking before anything is sent or
     changed (`context/overlamning-<sort>.md`, one per kind of area).

   The calendar is read only: Viska calls Composio's `GOOGLECALENDAR_EVENTS_LIST` and lists connected accounts,
   nothing else.

8. **Prompts name no one.** Whoever runs Viska is `{{användare}}` (full name) and `{{förnamn}}` in every prompt in
   `context/` and `src/areas.ts`; `src/user.ts` fills them in from `name` in `~/.viska/config.json` (or VISKA_NAME,
   or the Mac account's full name). `fill()`, `claudeOnce`, `ClaudeSession` and the handover all pass text through
   `personalise()`. `test/settings.test.ts` checks that no file in `context/` names a person.
