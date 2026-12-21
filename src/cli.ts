#!/usr/bin/env node
// viska: the meeting assistant that listens along, whispers what to bring up, and does the follow-up work.
// Records a meeting on two tracks, transcribes it live and afterwards, shows cards from Claude while you talk,
// preps before and follows up after; in three areas kept apart: Kunder, Privat and Jobb (README.md).

import { afterCommand } from "./commands/after.js";
import { calendarCommand, keyCommand } from "./commands/calendar.js";
import { check } from "./commands/check.js";
import { importMeeting } from "./commands/importera.js";
import { install } from "./commands/install.js";
import { mics, redo } from "./commands/misc.js";
import { prepareCommand } from "./commands/prepare.js";
import { prototypeCommand } from "./commands/prototype.js";
import { record } from "./commands/record.js";
import { settingsCommand } from "./commands/settings.js";
import { playSplash } from "./splash/play.js";

const VERSION = "0.10.0";
const TAGLINE = "lyssnar · viskar · följer upp";

const argv = process.argv.slice(2);
const args = new Set(argv);
const VALUE_FLAGS = ["--kund", "--område", "--datum", "--tid", "--titel"];
const command = argv.find((a, i) => !a.startsWith("-") && !VALUE_FLAGS.includes(argv[i - 1] ?? ""));
const value = (flag: string) => (argv.includes(flag) ? (argv[argv.indexOf(flag) + 1] ?? "") : undefined);

if (args.has("--version") || args.has("-v")) {
  process.stdout.write(`${VERSION}\n`);
  process.exit(0);
}
if (args.has("--help") || args.has("-h")) {
  process.stdout.write(
    [
      "viska — mötesassistent",
      "",
      "  viska                    visar dagens möten, du säger vad mötet är; spelar in, skriver ut, visar kort",
      "                           (↵ ↵ på startskärmen spelar in direkt)",
      "  viska spela-in           spelar in direkt, utan startskärm och förberedelse",
      "  viska inställningar      visar inställningarna och hur du ändrar dem (öppna, kort, ord)",
      "  viska kolla              visar vad som finns och vad som saknas",
      "  viska installera         hämtar det som saknas (--large: även KB-Whisper large)",
      "  viska mikrofoner         listar mikrofonerna; viska mikrofon <nummer> väljer en",
      "  viska renskriv [mapp]    renskriver ett sparat möte med KB-Whisper large",
      "  viska förbered <kontakt> sammanfattar tidigare möten och skriver en inför-brief (Opus)",
      "  viska efter [mapp]       efterarbetet för ett möte: förslag, bockar, sedan Claude Code",
      '  viska prototyp "<idé>"   bygger en prototyp i app-repot med påhittade data (p under mötet)',
      "  viska importera <fil> --kund <namn> --datum 2026-12-11 [--tid 14:00] [--titel <text>]",
      "                           tar in ett transkript från före Viska som ett möte med kontakten",
      "  viska nyckel             sparar din Composio-nyckel i nyckelringen (för kalendern)",
      "  viska kalender           kopplar dina kalendrar i Composio till områdena",
      "",
      "  tab på en textrad        prata i stället för att skriva (tab eller ↵ klar, esc ångra)",
      "",
      "  --kund <namn>            mötet är med den här kontakten (en fil i ~/Viska/<område>/kontakter)",
      "  --område <id>            kunder, privat eller ett jobbområde",
      "  --inga-kort              utan kort och utan efterarbete: allt stannar på datorn",
      "  --inget-efter            utan efterarbete när mötet är slut",
      "  --no-anim                utan startanimation",
      "  --version                visar versionen",
      "",
    ].join("\n"),
  );
  process.exit(0);
}

const rest = argv
  .slice(argv.indexOf(command ?? "") + 1)
  .filter((a, i, all) => !a.startsWith("-") && !VALUE_FLAGS.includes(all[i - 1] ?? ""));
switch (command) {
  case "kolla":
    process.exit(check());
    break;
  case "installera":
    process.exit(await install(argv));
    break;
  case "mikrofoner":
    process.exit(mics());
    break;
  case "mikrofon":
    process.exit(mics(rest[0]));
    break;
  case "renskriv":
    process.exit(await redo(rest[0]));
    break;
  case "importera":
    process.exit(
      importMeeting({
        file: rest[0],
        client: value("--kund"),
        date: value("--datum"),
        time: value("--tid"),
        title: value("--titel"),
        area: value("--område"),
      }),
    );
    break;
  case "prototyp":
    process.exit(await prototypeCommand(rest[0], value("--kund")));
    break;
  case "nyckel":
    process.exit(await keyCommand());
    break;
  case "kalender":
    process.exit(await calendarCommand());
    break;
  case "efter":
    process.exit(await afterCommand(rest[0]));
    break;
  case "inställningar":
  case "installningar":
    process.exit(settingsCommand(rest));
    break;
  case "spela-in": {
    const kund = value("--kund");
    const omrade = value("--område");
    process.exit(
      await record({
        cards: !args.has("--inga-kort"),
        followUp: !args.has("--inget-efter"),
        direct: true,
        ...(kund ? { client: kund } : {}),
        ...(omrade ? { area: omrade } : {}),
      }),
    );
    break;
  }
  case "förbered":
    process.exit(await prepareCommand(rest[0] ?? value("--kund"), value("--område")));
    break;
  case undefined: {
    const kund = value("--kund");
    const omrade = value("--område");
    if (kund === "" || omrade === "") {
      process.stderr.write("--kund och --område behöver ett namn, till exempel --kund exempel --område kunder\n");
      process.exit(1);
    }
    const animate = !args.has("--no-anim") && !process.env.VISKA_NO_ANIM;
    await playSplash({ tagline: TAGLINE, version: `v${VERSION} · inget möte igång` }, { animate });
    process.exit(
      await record({
        cards: !args.has("--inga-kort"),
        followUp: !args.has("--inget-efter"),
        ...(kund ? { client: kund } : {}),
        ...(omrade ? { area: omrade } : {}),
      }),
    );
    break;
  }
  default:
    process.stderr.write(`Okänt kommando: ${command}. viska --help visar vad som finns.\n`);
    process.exit(1);
}
