# viska

![viska](docs/viska-mark.jpg)

**A meeting assistant that lives in the terminal. It listens, whispers suggestions while you talk, and follows up afterwards.**

*Viska* is Swedish for "whisper". I used a hosted meeting recorder and wanted one that fits how I work: one that helps during the call too, keeps the audio on my own machine, transcribes Swedish properly, and hands the follow-up to an agent that asks before it does anything.

I designed it and built it with Claude Code. The interface is in Swedish, because that's the language of my calls.

![The startup animation](docs/screens/splash.gif)

## What it does

**Before the call.** `viska` lists today's meetings from your calendars. You type or say in one line what the meeting is and what you want from it. Claude works out which area and contact it belongs to and what to focus on, and you correct it with a single key. Viska then writes a short brief from earlier meetings with that contact. You can ask follow-up questions in a prep chat ("what did we promise last time?") or add reminders. If you planned the meeting with Claude somewhere else, Claude can drop an agenda into `~/Viska/inkorg/` and Viska picks it up.

![The start screen](docs/screens/start.png)

**During the call.** Viska records two tracks, your microphone and the computer's audio, and transcribes them live on your own Mac with KB-Whisper, the Swedish Whisper model from the National Library of Sweden. Claude reads along and shows short cards: an answer to something they just asked, a question worth asking, something on your agenda you haven't covered yet. Each card leads with a one-line answer, so you can read it without losing the thread. `d` shows why a card came up and `x` hides it. `p` builds a clickable prototype of what you're discussing, with made-up data, in a throwaway branch of your app, ready to screen-share a few minutes later.

![The live view during a call](docs/screens/live.png)

**After the call.** KB-Whisper large makes a clean transcript of the whole meeting. Claude proposes what to do next, depending on the kind of meeting: a follow-up email, issues in Linear, material you promised, updates to a job-application tracker. You tick what you want, and Claude Code does it in front of you, one step at a time. It shows every draft and asks before anything is created, and it never sends anything.

## Built to be trusted with real conversations

- **The audio never leaves the machine.** whisper.cpp runs on 127.0.0.1, for the live text and the clean pass alike. Only the text of the conversation goes to Claude, on your own Claude Code subscription. `--inga-kort` keeps everything local.
- **Separate areas that never mix.** Client work, personal calls (for example a job search) and an employer's meetings each have their own folder, contacts and history. A card or a brief only ever sees one area and one contact. Tests check this isolation.
- **Claude only reads when no one is watching.** Anything Viska runs on its own has no tools, or only named read tools, with everything that writes, sends or runs refused. The two exceptions are fenced: a prototype may write only inside its own throwaway worktree, with no network, and the follow-up runs interactively and asks first.
- **No client data in the repo.** Recordings, transcripts and contact files live in `~/Viska/`, outside the code.

## How it's built

- **TypeScript on Node 22, with no runtime dependencies.** The terminal UI, the live view and the startup animation are plain text and colour, so they look the same in Terminal.app and iTerm2.
- **Speech:** whisper.cpp (`whisper-server` for live text, `whisper-cli` for the clean pass) with KB-Whisper small and large, plus a pause-based segmenter for the audio. ffmpeg records the microphone and [audiotee](https://github.com/makeusabrew/audiotee) captures the system audio.
- **Models:** every model call goes through the Claude Code CLI (`claude -p`), so it runs on a Claude subscription with no Anthropic API key. Each task gets the model that fits it: Haiku for the live cards and for reading the start line, Sonnet for the prep chat and prototypes, Opus for briefs and follow-ups.
- **Calendar:** Google Calendar through Composio, read only.
- **Tests:** 82 tests with `node:test`, using stand-ins for Claude and Whisper, so the whole flow can be tested without a Mac, a microphone or a subscription.

```
src/
  start/       the start screen: today's meetings, one typed or spoken line, Claude's reading of it
  audio/       PCM helpers, the segmenter, the two audio sources
  transcribe/  whisper-server and whisper-cli
  meeting/     one meeting, the transcript model, echo and clean-up rules
  cards/       the live cards: one Claude session per meeting, what it is told, earlier meetings
  agenda/      agendas written by any Claude, matched to one meeting, ticked off by the cards
  prep/        the brief and the prep chat before a meeting
  after/       the plan after a meeting and the handover to Claude Code
  proto/       a prototype during a call, in a throwaway worktree
  ui/ splash/  the terminal UI and the startup animation
context/       the prompts and rules each step runs with
```

## Use it yourself

Viska is free to use under the MIT licence. You need:

- a Mac with macOS 14.2 or later, Node 22 and Homebrew
- Xcode's command line tools, since audiotee is built from source with Swift
- a Claude subscription with Claude Code signed in, for the cards, briefs and follow-ups
- calls in Swedish: KB-Whisper is trained for Swedish, and the interface is in Swedish too

```bash
git clone https://github.com/Iskareth/viska.git && cd viska
npm install && npm run build && npm link   # makes the viska command available everywhere
viska kolla                                # what's in place and what's missing
viska installera --large                   # ffmpeg, whisper.cpp, audiotee and both KB-Whisper models
viska mikrofoner                           # pick a microphone with: viska mikrofon <number>
claude                                     # sign in to Claude Code once, for the cards
viska inställningar namn "Anna Andersson"  # who you are, as the prompts and emails use it
viska nyckel                               # a Composio key for the calendars (optional)
viska kalender                             # which calendar belongs to which area
viska                                      # describe the meeting, then it records
```

The first time, macOS asks whether the terminal may use the microphone and record system audio: allow both. Headphones give the cleanest transcript.

**Your name.** Every prompt and follow-up email is written for whoever runs Viska. If you don't set a name, it uses your Mac account's full name.

**Your areas.** You start with two: Kunder, for meetings with clients and leads, and Privat, for your own calls (it's tuned for job interviews and recruiters). Add an area per employer, rename them or turn the cards off for one in `~/.viska/config.json` (`viska inställningar öppna`). Put a short `om.md` in each area's folder saying what the cards should know: what your business offers, or your own background.

**Optional connections.** Calendars come from Google Calendar through Composio. If your Claude Code is connected to Linear or Notion, the brief and the prep chat can read them, but never write to them. Viska works without all of these.

| Command | What it does |
| --- | --- |
| `viska` | describe the meeting, prepare, record, show cards, follow up |
| `viska spela-in` | record straight away |
| `viska förbered <contact>` | summarise earlier meetings and write a brief |
| `viska efter [folder]` | the follow-up for the latest meeting, or a given one |
| `viska prototyp "<idea>"` | build a prototype outside a call |
| `viska importera <file>` | bring in a transcript from before Viska |
| `viska renskriv [folder]` | re-transcribe a saved meeting with KB-Whisper large |
| `viska inställningar` | settings and how to change them |
| `viska kolla` | check the setup, area by area |

Settings live in `~/.viska/config.json`. Prototypes need an app repo with a small prototype kit in `src/web/proto/`; point `appRepo` at it.

## Licence

MIT: use it, change it and share it. I built it for my own calls in December 2026, so ideas and issues are welcome.
