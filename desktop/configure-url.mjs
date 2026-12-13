import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const value = process.env.WORKCHIME_URL;
if (!value) {
  throw new Error("Set WORKCHIME_URL to the deployed app URL before packaging the desktop app.");
}

const url = new URL(value);
const local = url.hostname === "localhost";
if ((url.protocol !== "https:" && !local) || (local ? url.pathname !== "/app" : url.pathname !== "/") || url.search || url.hash) {
  throw new Error("WORKCHIME_URL must be an HTTPS app origin; localhost may use /app for development.");
}

await writeFile(resolve("runtime-config.json"), `${JSON.stringify({ appUrl: url.toString() }, null, 2)}\n`);
