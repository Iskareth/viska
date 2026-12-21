#!/usr/bin/env node
// A stand-in for whisper.cpp's whisper-server, for tests: VISKA_WHISPER_SERVER=test/fake-whisper-server.mjs.
// It listens where it's told (127.0.0.1 only), answers /health, and answers every /inference with one sentence
// (FAKE_WHISPER_TEXT, or "Möte med Anna om offerterna."). With FAKE_WHISPER_SEEN=<file> it writes what it got:
// its arguments, the language, the prompt and the first bytes of the audio.

import { writeFileSync } from "node:fs";
import { createServer } from "node:http";

const args = process.argv.slice(2);
const value = (flag) => args[args.indexOf(flag) + 1];
const host = value("--host");
if (host !== "127.0.0.1") {
  process.stderr.write("fake-whisper-server: only 127.0.0.1\n");
  process.exit(2);
}

/** The fields of a multipart form, as latin1 strings (so the audio's bytes survive). */
function fields(body, type) {
  const boundary = type.match(/boundary=(?:"([^"]+)"|([^;]+))/);
  const b = `--${boundary?.[1] ?? boundary?.[2]}`;
  const out = {};
  for (const part of body.toString("latin1").split(b)) {
    const name = part.match(/name="([^"]+)"/)?.[1];
    if (!name) continue;
    out[name] = part.slice(part.indexOf("\r\n\r\n") + 4).replace(/\r\n$/, "");
  }
  return out;
}

createServer((req, res) => {
  if (req.url === "/health") return res.end('{"status":"ok"}');
  if (req.url !== "/inference" || req.method !== "POST") {
    res.statusCode = 404;
    return res.end();
  }
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const f = fields(Buffer.concat(chunks), req.headers["content-type"] ?? "");
    if (process.env.FAKE_WHISPER_SEEN)
      writeFileSync(
        process.env.FAKE_WHISPER_SEEN,
        JSON.stringify({ args, language: f.language, prompt: f.prompt ?? null, riff: (f.file ?? "").slice(0, 4) }),
      );
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ text: ` ${process.env.FAKE_WHISPER_TEXT ?? "Möte med Anna om offerterna."} ` }));
  });
}).listen(Number(value("--port")), host);
