// Local entry point only. Do not import the user's environment into Vite or the database.
import { randomBytes } from "node:crypto";
import { readFileSync, watchFile, writeFileSync } from "node:fs";
import { parseEnv } from "node:util";

delete process.env.DATABASE_URL;
delete process.env.DGIS_ISOCHRONE_URL;
Object.assign(process.env, {
  NODE_ENV: "development",
  HOST: "127.0.0.1",
  PORT: "5194",
  DATA_DIR: "./data/deslop-preview",
  GEOCODER_USER_AGENT: "Fatera/1.0 (https://github.com/sharukhanov/geo-home-finder)",
  FATERA_LIVE_PILOT: "1",
});

// A separate local-only login. Do not copy production credentials onto this machine.
const loginFile = ".env.admin.local";
delete process.env.ADMIN_TOKEN;
try {
  try {
    writeFileSync(loginFile, randomBytes(32).toString("base64url") + "\n", { mode: 0o600, flag: "wx" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  process.env.ADMIN_TOKEN = readFileSync(loginFile, "utf8").trim();
} catch {
  console.warn("Local administration disabled");
}

// Keep the signed local map usable after restarting the development server.
const mapKeyFile = ".env.map.local";
try {
  writeFileSync(mapKeyFile, randomBytes(32).toString("base64url"), { mode: 0o600, flag: "wx" });
} catch (e) {
  if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
}
process.env.MAP_SESSION_SECRET = readFileSync(mapKeyFile, "utf8").trim();

function refreshKey() {
  let key = "";
  try {
    const values = parseEnv(readFileSync(".env.local", "utf8")) as Record<string, string>;
    key = values.DGIS_API_KEY?.trim() ?? "";
  } catch {
    // Missing or unreadable files leave the preview waiting for a key.
  }
  if (key) process.env.DGIS_API_KEY = key;
  else delete process.env.DGIS_API_KEY;
}

refreshKey();
watchFile(".env.local", { interval: 1000, persistent: false }, refreshKey);
void import("./index");
