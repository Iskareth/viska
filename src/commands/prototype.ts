// `viska prototyp "<idé>" [--kund <namn>]`: a prototype outside a meeting, to prepare one before a call or try
// an idea. The same build as p during a meeting (src/proto/prototype.ts); the page is served until q.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Area, KINDS } from "../areas.js";
import { type Client, findContact } from "../cards/context.js";
import { areasOf, loadConfig } from "../config.js";
import { findAppRepo, Prototype } from "../proto/prototype.js";
import { find } from "../tools.js";
import { bold, COLORS, dim, paint, tilde, waitKey } from "../ui/term.js";

const say = (line = "") => process.stdout.write(`  ${line}\n`);

export async function prototypeCommand(idea: string | undefined, wanted?: string): Promise<number> {
  const config = loadConfig();
  if (!idea) {
    say('Så här: viska prototyp "offertlista med bilder" [--kund <namn>]');
    return 1;
  }
  const repo = findAppRepo(config.appRepo, homedir());
  const bin = find("claude");
  if (!repo) {
    say(paint('✗ Hittar inte app-repot: sätt "appRepo" i ~/.viska/config.json.', COLORS.warn));
    return 1;
  }
  if (!bin) {
    say(paint("✗ Claude Code saknas.", COLORS.warn));
    return 1;
  }
  // Prototypes belong to the areas that build them (Kunder); a contact from anywhere else isn't looked up.
  const areas = areasOf(config).filter((a) => KINDS[a.kind].prototypes);
  const home = areas[0];
  if (!home) {
    say(paint("✗ Inget område bygger prototyper.", COLORS.warn));
    return 1;
  }
  let client: Client | null = null;
  let area: Area = home;
  if (wanted) {
    const hit = findContact(areas, wanted);
    if ("error" in hit) {
      say(paint(`✗ ${hit.error}`, COLORS.warn));
      return 1;
    }
    ({ client, area } = hit.found);
  }
  const model = process.env.VISKA_PROTO_MODEL ?? "sonnet";
  const p = new Prototype(
    { idea, clientSlug: client?.slug ?? null, clientText: client ? readFileSync(client.path, "utf8") : "Ingen kontaktfil.", conversation: "" },
    { repo, base: config.protoBase, root: join(area.dir, "prototyper"), claude: bin, model, log: (l) => say(dim(l)) },
  );
  say(`${bold("Prototyp")} ${dim(`· ${idea} · Claude (${model}) · gren ${p.branch}`)}`);
  await p.build();
  if (p.state !== "klar" || !p.url) {
    say(paint(`✗ ${p.message}`, COLORS.warn));
    say(dim(`Mappen finns kvar: ${tilde(p.dir)}`));
    return 1;
  }
  say(`${paint("✓", COLORS.ok)} ${bold(p.url)}`);
  say(dim(`${p.message} · Mappen: ${tilde(p.dir)}`));
  if (process.stdin.isTTY) {
    say(dim("q stänger visningen (mappen och grenen finns kvar)."));
    await waitKey(["q"]);
  }
  p.stop();
  return 0;
}
