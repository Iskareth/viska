// The two tracks, as streams of 16 kHz mono 16-bit PCM:
//   Du    the microphone, through ffmpeg (avfoundation)
//   Kund  everything the computer plays, through audiotee (Core Audio taps): the other side of the call
//
// VISKA_FAKE=<folder> plays du.wav and kund.wav from that folder instead, in real time (VISKA_FAKE_SPEED to
// go faster), so the whole chain can be tried without a Mac or a call.

import { type ChildProcess, spawn } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Speaker } from "../meeting/transcript.js";
import { BYTES_PER_SAMPLE, SAMPLE_RATE } from "./pcm.js";

export type Source = { stop: () => Promise<void> };
export type SourceEvents = {
  data: (pcm: Buffer) => void;
  /** The program stopped by itself: its last words, for the person. */
  ended: (why: string) => void;
};

function program(cmd: string, args: string[], log: string, on: SourceEvents): Source {
  const child: ChildProcess = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
  let stopping = false;
  let lastErr = "";
  child.stdout?.on("data", (b: Buffer) => on.data(b));
  child.stderr?.on("data", (b: Buffer) => {
    lastErr = b.toString().trim().split("\n").at(-1) ?? lastErr;
    appendFileSync(log, b);
  });
  child.on("error", (e) => on.ended(`${cmd}: ${e.message}`));
  const exited = new Promise<void>((resolve) =>
    child.on("exit", (code) => {
      if (!stopping) on.ended(`${cmd.split("/").at(-1)} slutade (${code ?? "signal"}): ${lastErr}`);
      resolve();
    }),
  );
  return {
    stop: async () => {
      stopping = true;
      child.kill("SIGINT");
      const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
      await exited;
      clearTimeout(timer);
    },
  };
}

function fake(file: string, on: SourceEvents): Source {
  const pcm = readFileSync(file).subarray(44);
  const speed = Number(process.env.VISKA_FAKE_SPEED ?? 1);
  const chunk = SAMPLE_RATE * BYTES_PER_SAMPLE * 0.2; // 200 ms, as audiotee sends it
  let at = 0;
  const timer = setInterval(() => {
    // After the file: silence, like a call where nobody speaks.
    on.data(at < pcm.length ? pcm.subarray(at, at + chunk) : Buffer.alloc(chunk));
    at += chunk;
  }, 200 / speed);
  return { stop: async () => clearInterval(timer) };
}

export function startSource(who: Speaker, tools: { ffmpeg: string; audiotee: string }, mic: string, log: string, on: SourceEvents): Source {
  const fakeDir = process.env.VISKA_FAKE;
  if (fakeDir) return fake(join(fakeDir, who === "Du" ? "du.wav" : "kund.wav"), on);
  if (who === "Du") {
    const args = ["-hide_banner", "-loglevel", "error", "-f", "avfoundation", "-i", `:${mic}`];
    return program(tools.ffmpeg, [...args, "-ac", "1", "-ar", String(SAMPLE_RATE), "-f", "s16le", "-"], log, on);
  }
  // Any sample rate given makes audiotee convert, and converted audio comes out as 16-bit little-endian.
  return program(tools.audiotee, ["--sample-rate", String(SAMPLE_RATE)], log, on);
}
