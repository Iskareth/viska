// Areas in a temporary folder, for tests: Kunder, Privat and a Jobb area, like on Isak's Mac.
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Area, type AreaConfig, areaPaths } from "../src/areas.js";

export const TEST_AREAS: AreaConfig[] = [
  { id: "kunder", name: "Kunder", kind: "kunder", own: ["mittbolag.se"] },
  { id: "privat", name: "Privat", kind: "privat", own: ["isak.test@gmail.com"] },
  { id: "jobb-acme", name: "Jobb: Acme", kind: "jobb", own: ["acme.se"] },
];

export function testAreas(prefix = "viska-areas-"): { root: string; areas: Area[]; by: (id: string) => Area } {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const areas = TEST_AREAS.map((a) => areaPaths(root, a));
  for (const a of areas) {
    mkdirSync(a.meetings, { recursive: true });
    mkdirSync(a.contacts, { recursive: true });
  }
  return { root, areas, by: (id) => areas.find((a) => a.id === id) as Area };
}
