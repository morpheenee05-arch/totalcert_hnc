import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Project root — works from both src/server and dist/server. */
const here = dirname(fileURLToPath(import.meta.url));
export const rootDir = join(here, "..", "..");
export const dataDir = join(rootDir, "data");
export const publicDir = join(rootDir, "public");
export const viewsDir = join(rootDir, "views");
export const tcTransfersDir = join(dataDir, "tc-transfers");
export const uploadsDir = join(dataDir, "uploads");
