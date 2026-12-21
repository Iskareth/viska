// The transcript: who said what, when. "Du" is the microphone, "Kund" the computer's sound (everyone else in
// the call). Also the clean-up both the live text and the final pass need: Whisper's habit of inventing
// subtitle credits in silence, and the microphone hearing the speakers when there are no headphones.

export type Speaker = "Du" | "Kund";
export type Line = { who: Speaker; start: number; end: number; text: string };
export type Mark = { at: number };

/** Phrases Whisper produces from silence or noise, learnt from subtitles. Not things people say in a meeting. */
const INVENTED = [
  /^tack för att (ni|du) (tittade|lyssnade)/i,
  /undertext(er|ning)/i,
  /textning\.nu|svensktextning|amara\.org/i,
  /^\[?(blank_audio|musik|music|tystnad|silence)\]?$/i,
  /^\(?(musik|applåder|skratt)\)?$/i,
  /^(thank you|thanks for watching)/i,
];

/** The text as a person would read it, or null when there's nothing real in it. */
export function clean(text: string): string | null {
  const t = text
    .replace(/\[[^\]]*\]|\([^)]*\)/g, " ") // [BLANK_AUDIO], (musik)
    .replace(/\s+/g, " ")
    .trim();
  if (!t || !/[\p{L}\p{N}]/u.test(t)) return null;
  if (INVENTED.some((r) => r.test(t))) return null;
  return t;
}

const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1);

/** How much two texts share, 0–1: the words in common over the shorter text's words. */
export function overlap(a: string, b: string): number {
  const wa = new Set(words(a));
  const wb = new Set(words(b));
  if (!wa.size || !wb.size) return 0;
  let common = 0;
  for (const w of wa) if (wb.has(w)) common++;
  return common / Math.min(wa.size, wb.size);
}

/**
 * Without headphones the microphone also hears the client through the speakers, and the same words come out
 * twice, once as "Du". A Du line that mostly repeats a Kund line said at the same time is that echo.
 */
export function isEcho(du: Line, kund: Line[], window = 3): boolean {
  return kund.some(
    (k) => k.start - window <= du.end && du.start <= k.end + window && overlap(du.text, k.text) >= 0.6,
  );
}

export const clock = (s: number) => {
  const t = Math.max(0, Math.floor(s));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = t % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(sec).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};

/** Both tracks as one conversation: in time order, echoes dropped, a speaker's consecutive lines joined. */
export function merge(lines: Line[], joinGap = 1.5): Line[] {
  const kund = lines.filter((l) => l.who === "Kund");
  const kept = lines.filter((l) => l.who === "Kund" || !isEcho(l, kund)).sort((a, b) => a.start - b.start);
  const out: Line[] = [];
  for (const l of kept) {
    const prev = out.at(-1);
    if (prev && prev.who === l.who && l.start - prev.end <= joinGap) {
      prev.text = `${prev.text} ${l.text}`;
      prev.end = Math.max(prev.end, l.end);
    } else out.push({ ...l });
  }
  return out;
}

export function toMarkdown(title: string, meta: string[], lines: Line[], marks: Mark[] = []): string {
  const items: { at: number; text: string }[] = [
    ...lines.map((l) => ({ at: l.start, text: `**[${clock(l.start)}] ${l.who}:** ${l.text}` })),
    ...marks.map((m) => ({ at: m.at, text: `— ★ markering [${clock(m.at)}] —` })),
  ].sort((a, b) => a.at - b.at);
  return [`# ${title}`, "", ...meta.map((m) => `${m}  `), "", ...items.map((i) => `${i.text}\n`)].join("\n");
}
