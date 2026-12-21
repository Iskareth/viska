// Claude's markdown (the brief, an answer in the prep chat) as terminal lines: headings in bold, bullets with a
// hanging indent, paragraphs wrapped to the width, emphasis marks dropped. Pure, for tests.

import { bold, soft, wrap } from "./term.js";

/** **bold**, *italic*, `code` and [text](url) as plain words. */
export const plain = (s: string) =>
  s
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/(^|\W)[*_]([^*_]+)[*_](?=\W|$)/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");

export function renderMarkdown(md: string, cols: number): string[] {
  const w = Math.max(20, cols);
  const out: string[] = [];
  let blank = false;
  for (const raw of md.replace(/\r/g, "").split("\n")) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      if (out.length && !blank) out.push("");
      blank = true;
      continue;
    }
    blank = false;
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (heading) {
      if (out.length && out.at(-1) !== "") out.push("");
      for (const l of wrap(plain(heading[1] ?? ""), w)) out.push(bold(l));
      continue;
    }
    const bullet = line.match(/^(\s*)(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (bullet) {
      const indent = Math.min(4, Math.floor((bullet[1] ?? "").length / 2) * 2);
      const lead = `${" ".repeat(indent)}${/^\s*\d/.test(line) ? `${line.trim().split(/\s/)[0]} ` : "· "}`;
      wrap(plain(bullet[2] ?? ""), w - lead.length).forEach((l, i) => out.push(`${i ? " ".repeat(lead.length) : soft(lead)}${l}`));
      continue;
    }
    for (const l of wrap(plain(line.trim()), w)) out.push(l);
  }
  while (out.at(-1) === "") out.pop();
  return out;
}
