// Live transcription: whisper.cpp's server with KB-Whisper loaded once, on this machine only (127.0.0.1).
// Each utterance goes to it as a short WAV as soon as the person stops talking; one at a time, in order.

import { type ChildProcess, spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createServer } from "node:net";
import { cpus } from "node:os";
import { toWav } from "../audio/wav.js";

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });

export class Transcriber {
  private child: ChildProcess | null = null;
  private url = "";
  private queue: Promise<unknown> = Promise.resolve();
  /** Utterances waiting or being transcribed. */
  waiting = 0;

  constructor(
    private bin: string,
    private model: string,
    private log: string,
    private prompt = "",
  ) {}

  /** Starts the server and waits until the model is loaded (a few seconds). */
  async start(timeoutMs = 120_000) {
    const port = await freePort();
    this.url = `http://127.0.0.1:${port}`;
    const threads = String(Math.max(2, Math.min(8, cpus().length - 2)));
    const args = ["-m", this.model, "--host", "127.0.0.1", "--port", String(port), "-l", "sv", "-t", threads];
    this.child = spawn(this.bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    this.child.stdout?.on("data", (b: Buffer) => appendFileSync(this.log, b));
    this.child.stderr?.on("data", (b: Buffer) => appendFileSync(this.log, b));
    const exited = new Promise<never>((_, reject) =>
      this.child?.on("exit", (code) => reject(new Error(`whisper-server slutade (${code}). Se ${this.log}`))),
    );
    const ready = (async () => {
      const until = Date.now() + timeoutMs;
      while (Date.now() < until) {
        try {
          const res = await fetch(`${this.url}/health`);
          if (res.ok) return;
        } catch {}
        await new Promise((r) => setTimeout(r, 250));
      }
      throw new Error("whisper-server startade inte i tid");
    })();
    exited.catch(() => {}); // after start, an exit is the stop below, or shows up as failed requests
    await Promise.race([ready, exited]);
  }

  /** The text of one utterance. Queued: whisper-server takes one request at a time. */
  transcribe(pcm: Buffer): Promise<string> {
    this.waiting++;
    const job = this.queue.then(async () => {
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(toWav(pcm))], { type: "audio/wav" }), "u.wav");
      form.append("response_format", "json");
      form.append("language", "sv");
      form.append("temperature", "0.0");
      if (this.prompt) form.append("prompt", this.prompt);
      const res = await fetch(`${this.url}/inference`, { method: "POST", body: form });
      if (!res.ok) throw new Error(`whisper-server svarade ${res.status}`);
      const body = (await res.json()) as { text?: string; error?: string };
      if (body.error) throw new Error(body.error);
      return body.text ?? "";
    });
    const done = job.finally(() => this.waiting--);
    this.queue = done.catch(() => {});
    return done;
  }

  /** Waits for what's queued, then stops the server. */
  async stop() {
    await this.queue;
    this.child?.kill("SIGTERM");
  }
}
