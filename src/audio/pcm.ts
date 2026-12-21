// Audio in Viska is 16 kHz mono, 16-bit little-endian PCM everywhere: what audiotee and ffmpeg send, what the
// WAV files hold and what whisper.cpp reads.

export const SAMPLE_RATE = 16_000;
export const BYTES_PER_SAMPLE = 2;

/** Seconds of audio in a buffer of PCM bytes. */
export const seconds = (bytes: number) => bytes / BYTES_PER_SAMPLE / SAMPLE_RATE;

/** Root mean square of a block of samples, 0 (silence) to 1 (full scale). */
export function rms(pcm: Buffer, from = 0, to = pcm.length): number {
  const end = to - ((to - from) % BYTES_PER_SAMPLE);
  const n = (end - from) / BYTES_PER_SAMPLE;
  if (n <= 0) return 0;
  let sum = 0;
  for (let i = from; i < end; i += BYTES_PER_SAMPLE) {
    const s = pcm.readInt16LE(i) / 32768;
    sum += s * s;
  }
  return Math.sqrt(sum / n);
}

/** True when every sample is exactly zero: digital silence, which real microphones and rooms never make. */
export function allZero(pcm: Buffer): boolean {
  for (let i = 0; i < pcm.length; i++) if (pcm[i] !== 0) return false;
  return true;
}

/** A level for a meter: decibels mapped to 0–1, so speech fills most of it and room noise little. */
export const meterLevel = (r: number) => Math.max(0, Math.min(1, (20 * Math.log10(r + 1e-9) + 60) / 50));
