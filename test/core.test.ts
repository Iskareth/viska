// Tests for the parts that don't need a Mac: audio cutting, WAV files, the transcript's clean-up and merge,
// whisper-cli's JSON, the microphone list and the live view's layout.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { allZero, meterLevel, rms, SAMPLE_RATE } from "../src/audio/pcm.js";
import { Segmenter, type Utterance } from "../src/audio/vad.js";
import { toWav, WavWriter } from "../src/audio/wav.js";
import { clean, clock, isEcho, type Line, merge, overlap, toMarkdown } from "../src/meeting/transcript.js";
import { parseMics } from "../src/tools.js";
import { parseCliJson } from "../src/transcribe/final.js";
import { renderLive } from "../src/ui/live.js";

/** PCM for a piece of tone (amp > 0) or silence with a little room noise. */
function audio(parts: [seconds: number, amp: number][]): Buffer {
  const total = parts.reduce((n, [s]) => n + Math.round(s * SAMPLE_RATE), 0);
  const b = Buffer.alloc(total * 2);
  let i = 0;
  let seed = 1;
  for (const [s, amp] of parts) {
    for (let k = 0; k < Math.round(s * SAMPLE_RATE); k++, i++) {
      seed = (seed * 16807) % 2147483647;
      const noise = ((seed / 2147483647) * 2 - 1) * 0.001;
      const v = amp ? amp * Math.sin((2 * Math.PI * 220 * k) / SAMPLE_RATE) : noise;
      b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), i * 2);
    }
  }
  return b;
}

test("pcm: levels and digital silence", () => {
  const tone = audio([[0.1, 0.5]]);
  assert.ok(Math.abs(rms(tone) - 0.5 / Math.SQRT2) < 0.01);
  assert.ok(allZero(Buffer.alloc(100)));
  assert.ok(!allZero(tone));
  assert.equal(meterLevel(0), 0);
  assert.ok(meterLevel(0.3) > 0.8);
});

test("wav: header and a file that grows", () => {
  const wav = toWav(Buffer.alloc(3200));
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.equal(wav.readUInt32LE(40), 3200);
  const dir = mkdtempSync(join(tmpdir(), "viska-"));
  const w = new WavWriter(join(dir, "t.wav"));
  w.write(Buffer.alloc(1000, 1));
  w.write(Buffer.alloc(600, 2));
  w.close();
  const file = readFileSync(join(dir, "t.wav"));
  assert.equal(file.length, 44 + 1600);
  assert.equal(file.readUInt32LE(40), 1600);
  assert.equal(file.readUInt32LE(4), 36 + 1600);
});

test("vad: cuts at pauses, drops clicks, splits long monologues", () => {
  const got: Utterance[] = [];
  const seg = new Segmenter((u) => got.push(u));
  const pcm = audio([
    [1, 0],
    [1.2, 0.3], // a sentence
    [1, 0],
    [0.15, 0.3], // a click
    [1, 0],
    [13, 0.2], // a monologue
    [1, 0],
  ]);
  // In uneven pieces, as audio arrives.
  for (let off = 0; off < pcm.length; off += 3333) seg.push(pcm.subarray(off, off + 3333));
  seg.flush();
  assert.equal(got.length, 3, got.map((u) => `${u.start.toFixed(2)}–${u.end.toFixed(2)}`).join(", "));
  const [first, long1, long2] = got as [Utterance, Utterance, Utterance];
  assert.ok(first.start > 0.6 && first.start < 1.0, `starts just before the speech: ${first.start}`);
  assert.ok(first.end > 2.1 && first.end < 2.6, `ends just after it: ${first.end}`);
  assert.ok(long1.end - long1.start <= 12.01, "cut at the maximum length");
  assert.ok(long2.start >= long1.end - 0.05, "the rest follows on");
  assert.equal(first.pcm.length, Math.round((first.end - first.start) * SAMPLE_RATE) * 2);
});

test("transcript: invented subtitles and empty text are dropped", () => {
  assert.equal(clean("  Tack för att ni tittade!  "), null);
  assert.equal(clean("[BLANK_AUDIO]"), null);
  assert.equal(clean("Undertexter från Amara.org-gemenskapen"), null);
  assert.equal(clean("..."), null);
  assert.equal(clean(" Hur många offerter (musik) skickar ni? "), "Hur många offerter skickar ni?");
});

test("transcript: the microphone hearing the speakers is recognised as an echo", () => {
  const kund: Line = { who: "Kund", start: 10, end: 14, text: "Vi skickar ungefär tjugo offerter i veckan" };
  const echo: Line = { who: "Du", start: 10.3, end: 14.2, text: "skickar ungefär tjugo offerter i veckan" };
  const own: Line = { who: "Du", start: 15, end: 17, text: "Hur lång tid tar varje offert?" };
  const later: Line = { who: "Du", start: 40, end: 44, text: "Vi skickar ungefär tjugo offerter i veckan" };
  assert.ok(overlap(kund.text, echo.text) > 0.9);
  assert.ok(isEcho(echo, [kund]));
  assert.ok(!isEcho(own, [kund]));
  assert.ok(!isEcho(later, [kund]), "the same words much later are someone repeating them");
  const merged = merge([own, echo, kund]);
  assert.deepEqual(
    merged.map((l) => l.who),
    ["Kund", "Du"],
  );
});

test("transcript: a speaker's lines close together become one turn", () => {
  const lines: Line[] = [
    { who: "Kund", start: 0, end: 3, text: "Hej." },
    { who: "Kund", start: 3.5, end: 6, text: "Hur går det?" },
    { who: "Du", start: 7, end: 8, text: "Bra!" },
    { who: "Kund", start: 20, end: 22, text: "Ny fråga." },
  ];
  const merged = merge(lines);
  assert.equal(merged.length, 3);
  assert.equal(merged[0]?.text, "Hej. Hur går det?");
  const md = toMarkdown("Möte", ["Längd: 00:22"], merged, [{ at: 9 }]);
  assert.match(md, /\*\*\[00:00\] Kund:\*\* Hej\. Hur går det\?/);
  assert.match(md, /★ markering \[00:09\]/);
  assert.ok(md.indexOf("markering") < md.indexOf("Ny fråga"), "marks sit in time order");
  assert.equal(clock(3725), "1:02:05");
});

test("final pass: whisper-cli's JSON becomes lines in seconds", () => {
  const json = JSON.stringify({
    transcription: [
      { offsets: { from: 0, to: 2500 }, text: " Hej Anna." },
      { offsets: { from: 2500, to: 4000 }, text: " [BLANK_AUDIO]" },
      { offsets: { from: 4000, to: 7000 }, text: " Ska vi börja?" },
    ],
  });
  assert.deepEqual(parseCliJson(json, "Du"), [
    { who: "Du", start: 0, end: 2.5, text: "Hej Anna." },
    { who: "Du", start: 4, end: 7, text: "Ska vi börja?" },
  ]);
});

test("tools: ffmpeg's list of microphones", () => {
  const stderr = [
    "[AVFoundation indev @ 0x1] AVFoundation video devices:",
    "[AVFoundation indev @ 0x1] [0] FaceTime HD-kamera",
    "[AVFoundation indev @ 0x1] AVFoundation audio devices:",
    "[AVFoundation indev @ 0x1] [0] MacBook Pro-mikrofon",
    "[AVFoundation indev @ 0x1] [1] AirPods Pro",
    ": Input/output error",
  ].join("\n");
  assert.deepEqual(parseMics(stderr), [
    { index: "0", name: "MacBook Pro-mikrofon" },
    { index: "1", name: "AirPods Pro" },
  ]);
});

test("live view: fills the window, newest text at the bottom", () => {
  const lines: Line[] = Array.from({ length: 30 }, (_, i) => ({
    who: i % 2 ? "Du" : "Kund",
    start: i * 5,
    end: i * 5 + 4,
    text: i % 2
      ? `Svar ${i}: ja, det låter rimligt för oss.`
      : `Mening nummer ${i} som är lagom lång för att behöva brytas på två rader i ett smalt fönster bredvid samtalet.`,
  }));
  const rows = renderLive(
    { elapsed: 151, levels: { Du: 0.4, Kund: 0.9 }, lines, waiting: 1, problems: ["Hör inget från datorn."], notice: null },
    60,
    20,
  );
  const plain = rows.map((r) => r.replace(/\x1b\[[0-9;]*m/g, ""));
  assert.equal(rows.length, 20);
  assert.match(plain[0] ?? "", /REC 02:31/);
  assert.ok(plain.every((r) => [...r].length <= 60), "nothing wider than the window");
  assert.ok(plain.some((r) => r.includes("Svar 29")), "the newest line is shown");
  assert.ok(!plain.some((r) => r.includes("nummer 0 ")), "the oldest has scrolled away");
  assert.match(plain.at(-1) ?? "", /q avsluta/);
});
