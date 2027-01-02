import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { ProviderLimitError } from "./types";

type Bucket = "isochrone" | "routing" | "places" | "geocoder";
const caps = { isochrone: 500, routing: 300, places: 500, geocoder: 500, total: 1200 };
function cap(bucket: keyof typeof caps) {
  const value = Number(process.env["DGIS_LIMIT_" + bucket.toUpperCase()] ?? caps[bucket]);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

// A reservation is committed before the network call. Ambiguous failures count too.
// All processes sharing a key must use this same local volume and period.
export class Budget {
  private db: DatabaseSync;
  constructor(
    path: string,
    private period: string,
  ) {
    this.db = new DatabaseSync(path);
    this.db.exec(
      "PRAGMA busy_timeout=500; CREATE TABLE IF NOT EXISTS usage(period TEXT, api TEXT, n INTEGER NOT NULL, PRIMARY KEY(period,api))",
    );
  }
  reserve(api: Bucket) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const name of ["total", api] as const) {
        const used = Number(
          this.db.prepare("SELECT n FROM usage WHERE period=? AND api=?").get(this.period, name)?.n ?? 0,
        );
        if (!Number.isSafeInteger(used) || used < 0 || used >= cap(name)) throw new ProviderLimitError();
        this.db
          .prepare("INSERT INTO usage VALUES(?,?,1) ON CONFLICT(period,api) DO UPDATE SET n=n+1")
          .run(this.period, name);
      }
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  snapshot() {
    return Object.entries(caps).map(([name]) => ({
      name,
      limit: cap(name as keyof typeof caps),
      used: Number(
        this.db.prepare("SELECT n FROM usage WHERE period=? AND api=?").get(this.period, name)?.n ?? 0,
      ),
    }));
  }
  close() {
    this.db.close();
  }
}

let ledger: Budget | undefined;
export function getBudget() {
  if (!ledger) {
    const dir = process.env.DATA_DIR;
    if (!dir && process.env.NODE_ENV === "production") throw Error("Set persistent DATA_DIR for quota");
    ledger = new Budget(dir ? join(dir, "quota.sqlite") : ":memory:", process.env.DGIS_PERIOD || "pilot");
  }
  return ledger;
}

let active = 0;
const waiting = new Set<() => void>();
const cooldown = new Map<Bucket, number>();
const failures = new Map<Bucket, number>();
function failed(api: Bucket) {
  const count = (failures.get(api) ?? 0) + 1;
  failures.set(api, count);
  if (count >= 3) cooldown.set(api, Date.now() + 60_000);
}
export async function guardedFetch(api: Bucket, send: () => Promise<Response>) {
  if (active >= 8) {
    if (waiting.size >= 100) throw new ProviderLimitError();
    await new Promise<void>((resolve, reject) => {
      const next = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        waiting.delete(next);
        reject(new ProviderLimitError());
      }, 3000);
      waiting.add(next);
    });
  } else active++;
  try {
    if ((cooldown.get(api) ?? 0) > Date.now()) throw new ProviderLimitError();
    try {
      getBudget().reserve(api);
    } catch {
      throw new ProviderLimitError();
    }
    let response: Response;
    try {
      response = await send();
    } catch (e) {
      failed(api);
      throw e;
    }
    if (
      response.status === 429 ||
      response.status === 403 ||
      response.status === 401 ||
      response.status >= 500
    )
      failed(api);
    else failures.set(api, 0);
    return response;
  } finally {
    const next = waiting.values().next().value;
    if (next) {
      waiting.delete(next);
      next();
    } else active--;
  }
}
