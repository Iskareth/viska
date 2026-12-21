// Where Viska keeps its things, and the few settings a person may change (in ~/.viska/config.json).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Area, type AreaConfig, areaPaths, DEFAULT_AREAS } from "./areas.js";

export const HOME = process.env.VISKA_HOME ?? join(homedir(), ".viska");
export const PATHS = {
  bin: join(HOME, "bin"),
  models: join(HOME, "models"),
  src: join(HOME, "src"),
  config: join(HOME, "config.json"),
};

/** KB-Whisper from KBLab at the National Library of Sweden, in whisper.cpp's format. */
export const MODELS = {
  small: {
    file: "kb-whisper-small-q5_0.bin",
    url: "https://huggingface.co/KBLab/kb-whisper-small/resolve/main/ggml-model-q5_0.bin",
    about: "ungefär 190 MB",
    use: "texten under mötet",
  },
  large: {
    file: "kb-whisper-large-q5_0.bin",
    url: "https://huggingface.co/KBLab/kb-whisper-large/resolve/main/ggml-model-q5_0.bin",
    about: "ungefär 1 GB",
    use: "renskrivningen efteråt",
  },
} as const;
export type ModelName = keyof typeof MODELS;

export type Config = {
  /** Whose meetings these are, as the prompts and emails use it: "Förnamn Efternamn" (user.ts). */
  name?: string;
  /** The microphone, as ffmpeg numbers it (viska mikrofoner lists them). */
  mic: string;
  /** Where the areas' folders are: ~/Viska/<område>/ (areas.ts). */
  root: string;
  /** The areas: Kunder and Privat to begin with, one Jobb area per employer later. */
  areas: AreaConfig[];
  /** Words Whisper should expect: names and terms that come up in meetings. */
  vocabulary: string;
  /** Live cards on or off, everywhere; an area can also turn them off for itself. */
  cards: boolean;
  /** The app repo prototypes are built in (it needs the kit in src/web/proto). */
  appRepo?: string;
  /** What a prototype branches from. */
  protoBase: string;
};

const DEFAULT: Config = {
  mic: "0",
  root: join(homedir(), "Viska"),
  areas: DEFAULT_AREAS,
  vocabulary: "offert, offertutkast, Outlook, prislista, automation",
  cards: true,
  protoBase: "origin/main",
};

export function loadConfig(): Config {
  if (!existsSync(PATHS.config)) return { ...DEFAULT };
  try {
    return { ...DEFAULT, ...(JSON.parse(readFileSync(PATHS.config, "utf8")) as Partial<Config>) };
  } catch {
    return { ...DEFAULT };
  }
}

export function saveConfig(c: Config) {
  mkdirSync(HOME, { recursive: true });
  writeFileSync(PATHS.config, `${JSON.stringify(c, null, 2)}\n`);
}

/** The areas with their folders. */
export const areasOf = (c: Config): Area[] => c.areas.map((a) => areaPaths(c.root, a));
export const areaById = (c: Config, id: string) => areasOf(c).find((a) => a.id === id) ?? null;

export const modelPath = (m: ModelName) => process.env[`VISKA_MODEL_${m.toUpperCase()}`] ?? join(PATHS.models, MODELS[m].file);
