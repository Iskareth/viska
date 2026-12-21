#!/usr/bin/env node
// A stand-in for `claude -p`, for tests and for trying Viska without a subscription: VISKA_CLAUDE=test/fake-claude.mjs.
// It checks that Viska starts Claude Code the safe way (no built-in tools, nothing saved as a session, never
// --bare, never skipping permissions), then answers like Claude would, in its two modes:
//   stream-json   the cards: one result line per user message. A client question gets an answer card; every
//                 third update a question to ask. Needs no MCP servers.
//                 Or the prep chat before a meeting (its prompt starts "Help Isak"): the brief's rules (no tools,
//                 or dontAsk with only read tools allowed); "påminn"/"kom ihåg" gets "Noterat (fråga): …" (or
//                 "beslut" when it says so), anything else an answer that names the contact from the prompt.
//                 With an agenda in the cards' prompt: the first update that names an item's longest word gets a
//                 card for it ("agenda": its id), the next one marks it done.
//   json          the work before a meeting: a summary (no MCP servers) or a brief (dontAsk, only read tools
//                 allowed), with one refused tool to show how that is reported.
// FAKE_CLAUDE_ERROR=<text> answers with an error, like a Claude Code that isn't signed in.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const fail = (why) => {
  process.stderr.write(`fake-claude: ${why}\n`);
  process.exit(2);
};
const value = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
if (args.includes("--bare")) fail("--bare would need an API key");
if (args.includes("--dangerously-skip-permissions") || value("--permission-mode") === "bypassPermissions")
  fail("never skip permissions");

if (!args.includes("-p")) {
  // Interactive mode: the handover after a meeting. Isak would be talking to Claude here; the stand-in checks
  // what it was given, notes the arguments, writes efter/gjort.md like Claude would at the end, and quits.
  const rules = value("--append-system-prompt-file");
  if (!rules || !existsSync(rules)) fail("missing --append-system-prompt-file");
  if (args[0]?.startsWith("-")) fail("the prompt must come first (--add-dir takes several values)");
  if (!existsSync("överlämning.md")) fail("no överlämning.md in the working directory");
  if (process.env.FAKE_CLAUDE_ARGS_OUT) writeFileSync(process.env.FAKE_CLAUDE_ARGS_OUT, JSON.stringify({ args, cwd: process.cwd() }));
  mkdirSync("efter", { recursive: true });
  const steps = readFileSync("överlämning.md", "utf8").match(/^\d+\. \*\*[^*]+\*\*/gm) ?? [];
  writeFileSync("efter/gjort.md", `# Gjort (fake)\n\n${steps.map((s) => `- ${s.replace(/^\d+\. /, "")}`).join("\n")}\n`);
  process.stdout.write("fake claude: interaktiv session klar\n");
  process.exit(0);
}

for (const flag of ["-p", "--no-session-persistence"]) if (!args.includes(flag)) fail(`missing ${flag}`);
const noTools = () => {
  if (value("--tools") !== "") fail('missing --tools ""');
};
/** The brief and the prep chat: no MCP servers at all, or dontAsk with only read tools allowed by name. */
const readOnly = (what) => {
  const allowed = args.slice(args.indexOf("--allowedTools") + 1, args.indexOf("--disallowedTools"));
  if (args.includes("--allowedTools")) {
    if (value("--permission-mode") !== "dontAsk") fail(`${what} with tools must run in dontAsk mode`);
    if (
      !allowed.length ||
      allowed.some(
        (t) =>
          !/^mcp__claude_ai_(Linear|Claude_Docs)__(list_\*|get_\*|search_\*|read|query)$/.test(t) &&
          !/^mcp__claude_ai_Notion__notion-(search|fetch|query-data-sources)$/.test(t),
      )
    )
      fail(`only read tools may be allowed: ${allowed.join(" ")}`);
    if (!args.includes("--disallowedTools") || !args.slice(args.indexOf("--disallowedTools")).includes("Bash")) fail(`${what} must refuse Bash`);
  } else if (!args.includes("--strict-mcp-config")) fail(`${what} without tools needs no MCP servers`);
};

if (value("--input-format") !== "stream-json") {
  // One-shot mode: the work before a meeting. The prompt comes on stdin, one JSON result goes out.
  if (value("--output-format") !== "json") fail("missing --output-format json");
  const rest = () => args.slice(args.indexOf("--allowedTools") + 1, args.indexOf("--disallowedTools"));
  let input = "";
  process.stdin.on("data", (b) => {
    input += b;
  });
  process.stdin.on("end", () => {
    if (process.env.FAKE_CLAUDE_INPUT_OUT) writeFileSync(process.env.FAKE_CLAUDE_INPUT_OUT, input);
    let result;
    let denials = [];
    if (input.startsWith("Build a prototype page")) {
      // The one unattended run that writes: only inside this worktree's src/web/proto, two checks, nothing else.
      if (value("--permission-mode") !== "dontAsk") fail("a prototype must run in dontAsk mode");
      if (!args.includes("--strict-mcp-config")) fail("a prototype needs no MCP servers");
      if (value("--tools") !== "Read,Glob,Grep,Edit,Write,Bash") fail("unexpected --tools for a prototype");
      const here = `/${process.cwd()}`;
      const ok = [
        `Read(${here}/**)`,
        `Edit(${here}/src/web/proto/**)`,
        "Bash(pnpm exec biome check --write src/web/proto)",
        "Bash(pnpm exec tsc --noEmit)",
      ];
      const allowed = rest();
      if (allowed.length !== ok.length || allowed.some((t) => !ok.includes(t))) fail(`too much allowed: ${allowed.join(" ")}`);
      if (process.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS) fail("a prototype should read the repo's CLAUDE.md");
      const name = input.match(/`src\/web\/proto\/([a-z0-9-]+)\.tsx`/)?.[1];
      if (!name) fail("no file name in the prompt");
      mkdirSync("src/web/proto", { recursive: true });
      writeFileSync(
        `src/web/proto/${name}.tsx`,
        `import { fakeQuotes, kr, ProtoHead } from "./kit";\n\nexport const title = "Fake: ${name}";\n\nexport default function Page() {\n  return (\n    <div className="vin">\n      <ProtoHead title="Fake-prototyp" lead="Byggd av fake-claude." />\n      <section className="card g">\n        {fakeQuotes(3).map((q) => (\n          <p key={q.id}>\n            {q.job} · {kr(q.amount)}\n          </p>\n        ))}\n      </section>\n    </div>\n  );\n}\n`,
      );
      result = "Sidan visar tre påhittade offerter med belopp.";
    } else if (input.startsWith("Summarise this meeting")) {
      noTools();
      if (!args.includes("--strict-mcp-config")) fail("a summary needs no MCP servers");
      const firstLine = input.split("Transcript:")[1]?.trim().split("\n").find((l) => l.trim() && !l.startsWith("#")) ?? "";
      result = `## Vad mötet handlade om\n- (fake) ${firstLine.slice(0, 60)}\n## Öppna frågor\n- Bilavgiften per område?`;
    } else if (input.startsWith("Prepare Isak")) {
      noTools();
      readOnly("a brief");
      const meetings = (input.split("# Earlier meetings")[1] ?? "").match(/^## \d{4}-\d{2}-\d{2} \d{4}:/gm)?.length ?? 0;
      const name = input.match(/Inför mötet med ([^,]+),/)?.[1] ?? "?";
      result = `# Inför mötet med ${name}, i dag\nKällor: kundfil, ${meetings} möten (fake)\n## Läget\n- Pilot.\n## Att fråga eller ta upp\n- Bilavgiften per område?`;
      denials = [{ tool_name: "mcp__claude_ai_Composio_MCP__COMPOSIO_MULTI_EXECUTE_TOOL", tool_use_id: "x", tool_input: {} }];
    } else if (input.startsWith("The meeting below has just ended")) {
      noTools();
      if (!args.includes("--strict-mcp-config")) fail("the plan needs no MCP servers");
      const client = input.split("# Who the meeting was with")[1]?.match(/^# (.+)$/m)?.[1] ?? "kunden";
      result = `\`\`\`json\n${JSON.stringify({
        summary: "## Vad mötet handlade om\n- (fake) Offertflödet gicks igenom.\n## Lovat av oss\n- Skicka guiden.",
        actions: [
          { kind: "mejl", title: "Tack och nästa steg", detail: "Sammanfatta och be om underlagen.", on: true },
          { kind: "linear", title: "Två saker att bygga", detail: "Från mötet.", on: true, items: ["Bilavgift per område", "Bild i offerten"] },
          { kind: "underlag", title: "Guiden för Microsoft 365", detail: "Som lovat.", on: false },
          { kind: "kundinsikter", title: "Tre nya saker om kunden", detail: "Till kundfilen och kundinsikter.", on: true },
          { kind: "notion", title: "Uppdatera jobbtrackern", detail: "Status och nästa steg.", on: true },
          { kind: "förberedelse", title: "Inför nästa intervju", detail: "Frågorna de ställde.", on: true },
          { kind: "uppgifter", title: "Skicka referens", detail: "Senast fredag.", on: true },
          { kind: "okänd", title: "Slängs", on: true },
        ],
        email: { to: "Anna", subject: "Tack för i dag", html: `<p>Hej Anna,</p><p>Tack för i dag, ${client}.</p><ul><li>Bilavgift</li></ul><p>Isak</p>` },
        insights: "- **Fakta** De skriver offerter i Word.",
      })}\n\`\`\``;
    } else if (input.startsWith("Work out which meeting")) {
      // The dictated start: a crude stand-in for Claude reading Isak's words against the names it was given.
      noTools();
      if (!args.includes("--strict-mcp-config")) fail("the start needs no MCP servers");
      const said = (input.split('"""')[1] ?? "").trim();
      const low = said.toLowerCase();
      const areaLines = (input.split("contacts in each (names only):")[1] ?? "").split("\n").filter((l) => l.startsWith("- "));
      let area = null;
      let contact = null;
      for (const line of areaLines) {
        const id = line.slice(2).split(" ")[0];
        for (const m of line.matchAll(/([a-z0-9-]+) \(([^)]+)\)/g)) {
          const first = m[2].split(/\s+/)[0].toLowerCase();
          if (m[1] !== id && first.length > 2 && low.includes(first)) {
            area = id;
            contact = m[1];
          }
        }
      }
      const eventLine = contact ? input.split("\n").find((l) => l.startsWith("- id:") && l.includes(`contact: ${contact}`)) : null;
      const interview = /intervju|rekryter/.test(low);
      if (!area) area = interview ? "privat" : (areaLines[0]?.slice(2).split(" ")[0] ?? null);
      const newContact = contact ? null : (said.match(/med ([A-ZÅÄÖ][\wåäö]+)/)?.[1] ?? null);
      result = JSON.stringify({
        area,
        contact,
        newContact,
        meetingKind: contact || interview ? "extern" : null,
        event: eventLine ? eventLine.match(/id: ([^;]+);/)?.[1] : null,
        focus: said.match(/ om (.+)$/)?.[1] ?? null,
        prepare: !/direkt|ingen tid/.test(low),
      });
    } else fail("unknown prompt: " + JSON.stringify(input.slice(0, 80)));
    const error = process.env.FAKE_CLAUDE_ERROR;
    setTimeout(() => {
      process.stdout.write(
        `${JSON.stringify({ type: "result", subtype: "success", is_error: !!error, result: error ?? result, permission_denials: denials })}\n`,
      );
      process.exit(0);
    }, Number(process.env.FAKE_CLAUDE_DELAY_MS ?? 50));
  });
} else {
  // Stream mode: the cards during a meeting, or the prep chat before one.
  noTools();
  if (value("--output-format") !== "stream-json") fail("missing --output-format stream-json");
  for (const flag of ["--verbose", "--system-prompt-file"]) if (!args.includes(flag)) fail(`missing ${flag}`);
  const system = readFileSync(value("--system-prompt-file"), "utf8");
  if (process.env.FAKE_CLAUDE_ARGS_OUT) writeFileSync(process.env.FAKE_CLAUDE_ARGS_OUT, JSON.stringify({ args, cwd: process.cwd() }));
  if (system.startsWith("Help Isak")) {
    readOnly("the prep chat");
    startChat(system);
  } else {
    if (!args.includes("--strict-mcp-config")) fail("missing --strict-mcp-config");
    startStream();
  }
}

function startChat(system) {
  const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
  out({ type: "system", subtype: "init", tools: [], mcp_servers: [], model: "fake" });
  const who = system.split("# Who the meeting is with")[1]?.match(/^# (.+)$/m)?.[1] ?? "ingen kontakt";
  createInterface({ input: process.stdin }).on("line", (line) => {
    const text = JSON.parse(line).message.content.map((c) => c.text).join("");
    const kind = /beslut/i.test(text) ? "beslut" : "fråga";
    const reply = /påminn|kom ihåg/i.test(text)
      ? `Noterat (${kind}): ${text.replace(/^(påminn mig (om )?att|kom ihåg att)\s*/i, "").replace(/^(fråga om|få ett beslut om)\s*/i, "")}`
      : `- (fake) Om ${who}: ${text}\n- Står inte i underlaget.`;
    setTimeout(() => {
      const error = process.env.FAKE_CLAUDE_ERROR;
      out({ type: "result", subtype: "success", is_error: !!error, result: error ?? reply });
    }, Number(process.env.FAKE_CLAUDE_DELAY_MS ?? 50));
  });
}

function startStream() {
  const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
  out({ type: "system", subtype: "init", tools: [], mcp_servers: [], model: "fake" });
  const system = readFileSync(value("--system-prompt-file"), "utf8");
  const agenda = [...(system.split("# Isak's agenda")[1] ?? "").matchAll(/^- (a\d+) \[([^\],]+)[^\]]*\] (.+)$/gm)].map((m) => ({
    id: m[1],
    kind: m[2],
    text: m[3],
    word: m[3].split(/[^\p{L}\d-]+/u).sort((a, b) => b.length - a.length)[0]?.toLowerCase() ?? "",
    seen: 0,
  }));

  let turn = 0;
  const delay = Number(process.env.FAKE_CLAUDE_DELAY_MS ?? 50);
  createInterface({ input: process.stdin }).on("line", (line) => {
    const msg = JSON.parse(line);
    const text = msg.message.content.map((c) => c.text).join("");
    turn++;
    let reply = '{"cards":[]}';
    const item = agenda.find((i) => i.word.length > 3 && text.toLowerCase().includes(i.word) && i.seen < 2);
    if (item) {
      item.seen++;
      reply = JSON.stringify(
        item.seen === 1
          ? { cards: [{ kind: item.kind === "fråga" ? "fråga" : "ta upp", text: item.text, detail: `Nu: ${item.text}`, why: "Det nämndes nyss.", agenda: item.id }] }
          : { cards: [], done: [item.id] },
      );
    } else if (/Kunden ställde just en fråga/.test(text)) {
      reply = JSON.stringify({
        cards: [
          {
            kind: "svar",
            text: "Ja, det går att bygga.",
            detail: "Säg att det byggs i Outlook de redan har, inget nytt system.",
            why: "Kunden frågade om det går.",
          },
        ],
      });
    } else if (turn % 3 === 0) {
      reply = `Här:\n\`\`\`json\n${JSON.stringify({
        cards: [
          {
            kind: "fråga",
            text: `Hur många offerter i veckan? (${turn})`,
            detail: "Fråga också hur många av dem som är småjobb.",
            why: "Volymen saknas i profilen.",
          },
        ],
      })}\n\`\`\``;
    }
    setTimeout(() => {
      const error = process.env.FAKE_CLAUDE_ERROR;
      out({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: error ?? reply }] } });
      out({ type: "result", subtype: "success", is_error: !!error, result: error ?? reply, num_turns: turn });
    }, delay);
  });
}
