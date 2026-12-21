// Files that ship with Viska: the prompts and defaults in context/.

import { fileURLToPath } from "node:url";

export const repoFile = (name: string) => fileURLToPath(new URL(`../context/${name}`, import.meta.url));
