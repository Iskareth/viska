// WAV files: a 44-byte header in front of 16 kHz mono 16-bit PCM. The writer appends as audio arrives and
// fixes the sizes in the header when it closes, so a recording is a playable file even while it grows.

import { closeSync, openSync, writeSync } from "node:fs";
import { BYTES_PER_SAMPLE, SAMPLE_RATE } from "./pcm.js";

export function wavHeader(dataBytes: number): Buffer {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0, "ascii");
  h.writeUInt32LE(36 + dataBytes, 4);
  h.write("WAVE", 8, "ascii");
  h.write("fmt ", 12, "ascii");
  h.writeUInt32LE(16, 16); // fmt chunk size
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(SAMPLE_RATE, 24);
  h.writeUInt32LE(SAMPLE_RATE * BYTES_PER_SAMPLE, 28); // bytes per second
  h.writeUInt16LE(BYTES_PER_SAMPLE, 32); // block align
  h.writeUInt16LE(16, 34); // bits per sample
  h.write("data", 36, "ascii");
  h.writeUInt32LE(dataBytes, 40);
  return h;
}

/** A whole WAV file in memory, for one utterance sent to whisper.cpp. */
export const toWav = (pcm: Buffer) => Buffer.concat([wavHeader(pcm.length), pcm]);

export class WavWriter {
  private fd: number;
  private bytes = 0;
  private sinceFix = 0;

  constructor(readonly path: string) {
    this.fd = openSync(path, "w");
    writeSync(this.fd, wavHeader(0));
  }

  write(pcm: Buffer) {
    writeSync(this.fd, pcm, 0, pcm.length, 44 + this.bytes);
    this.bytes += pcm.length;
    this.sinceFix += pcm.length;
    // Keep the header roughly right every ten seconds, so a crash still leaves a file that plays.
    if (this.sinceFix >= SAMPLE_RATE * BYTES_PER_SAMPLE * 10) this.fixHeader();
  }

  get length() {
    return this.bytes;
  }

  private fixHeader() {
    writeSync(this.fd, wavHeader(this.bytes), 0, 44, 0);
    this.sinceFix = 0;
  }

  close() {
    this.fixHeader();
    closeSync(this.fd);
  }
}
