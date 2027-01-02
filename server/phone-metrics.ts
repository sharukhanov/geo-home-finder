import type { Express } from "express";
import { createHash } from "node:crypto";
import { insertEventSchema, type InsertEvent } from "@shared/schema";
import { aggregate, normalizeEvent, type RecordRow } from "./analytics";
import { phone } from "./map-session";

// Only the Mac's local preview accepts test events. No LAN admin routes or shared DB.
export const localMonitor =
  process.env.NODE_ENV === "development" &&
  process.env.FATERA_LIVE_PILOT === "1" &&
  process.env.HOST === "127.0.0.1" &&
  process.env.PORT === "5194";
export const relayEnabled = phone && process.env.FATERA_PHONE_METRICS === "1";
const endpoint = "/api/local-phone-events";

export async function forwardPhoneEvent(event: InsertEvent) {
  if (!relayEnabled || !/^[a-f0-9]{32}$/.test(event.userId)) return false;
  const res = await fetch("http://127.0.0.1:5194" + endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Fatera-Preview": "1" },
    redirect: "error",
    signal: AbortSignal.timeout(2000),
    body: JSON.stringify(event),
  });
  return res.status === 204;
}

export class PhoneMonitor {
  private rows: RecordRow[] = [];
  private truncated = false;
  trim(now: number) {
    while (this.rows.length && this.rows[0].createdAt.getTime() <= now - 7200000) this.rows.shift();
    if (!this.rows.length) this.truncated = false;
  }
  record(input: unknown, now = Date.now()) {
    const parsed = insertEventSchema.safeParse(input);
    if (!parsed.success || !/^[a-f0-9]{32}$/.test(parsed.data.userId)) return false;
    const event = normalizeEvent(parsed.data);
    if (!event) return false;
    this.trim(now);
    const userId = createHash("sha256").update(event.userId).digest("hex");
    this.rows.push({ ...event, userId, createdAt: new Date(now) });
    if (this.rows.length > 5000) {
      this.rows.shift();
      this.truncated = true;
    }
    return true;
  }
  snapshot(now = Date.now()) {
    this.trim(now);
    const recent = this.rows
      .filter((row) => row.name !== "view")
      .slice(-15)
      .reverse()
      .map((row) => {
        const { target, demo } = JSON.parse(row.props!);
        return { at: row.createdAt.toISOString(), name: row.name, target, demo };
      });
    return { report: aggregate(this.rows, 7, false, now, this.truncated), recent };
  }
}

export const phoneMonitor = new PhoneMonitor();
export function registerPhoneReceiver(app: Express) {
  if (!localMonitor) return;
  setInterval(() => phoneMonitor.trim(Date.now()), 60000).unref();
  app.post(endpoint, (req, res) => {
    if (
      req.socket.remoteAddress !== "127.0.0.1" ||
      req.get("origin") ||
      req.get("X-Fatera-Preview") !== "1" ||
      !req.is("application/json")
    )
      return res.sendStatus(404);
    res.sendStatus(phoneMonitor.record(req.body) ? 204 : 400);
  });
}
