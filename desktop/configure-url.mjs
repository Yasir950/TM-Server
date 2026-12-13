import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const value = process.env.WORKCHIME_URL;
if (!value) {
  throw new Error("Set WORKCHIME_URL to the deployed app URL before packaging the desktop app.");
}

const url = new URL(value);
if ((url.protocol !== "https:" && url.hostname !== "localhost") || url.pathname !== "/app" || url.search || url.hash) {
  throw new Error("WORKCHIME_URL must be an HTTPS app URL ending in /app (localhost is allowed for development).");
}

await writeFile(resolve("runtime-config.json"), `${JSON.stringify({ appUrl: url.toString() }, null, 2)}\n`);
