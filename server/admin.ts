import { getBudget } from "./providers/budget";
import { localMonitor, phoneMonitor } from "./phone-metrics";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Express, Request, RequestHandler } from "express";
import rateLimit from "express-rate-limit";
import { storage } from "./storage-instance";
import { renderLogin, renderStatsPage, renderPhonePage } from "./stats-page";
import type { Report } from "./analytics";

const ttl = 30 * 60000;
const sessions = new Map<string, number>();
const cookie = "fatera_admin";
const secret = () => process.env.ADMIN_TOKEN?.trim() ?? "";
function equal(value: unknown) {
  if (typeof value !== "string" || value.length > 512) return false;
  const actual = Buffer.from(value),
    expected = Buffer.from(secret());
  return expected.length >= 32 && actual.length === expected.length && timingSafeEqual(actual, expected);
}
function getSession(req: Request) {
  return req.headers.cookie?.match(/(?:^|;\s*)fatera_admin=([a-f0-9]{64})(?:;|$)/)?.[1] ?? "";
}
function canRead(req: Request, allowCookie = true) {
  const header = req.get("authorization");
  if (header?.startsWith("Bearer ")) return equal(header.slice(7));
  return allowCookie && (sessions.get(getSession(req)) ?? 0) > Date.now();
}
export const adminHeaders: RequestHandler = (req, res, next) => {
  res.set({
    "Cache-Control": "no-store, private",
    "Referrer-Policy": "same-origin",
    "X-Robots-Tag": "noindex, nofollow",
    "Content-Security-Policy":
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; style-src 'unsafe-inline'",
    "X-Content-Type-Options": "nosniff",
  });
  const local =
    process.env.NODE_ENV !== "production" && ["127.0.0.1", "localhost", "[::1]"].includes(req.hostname);
  if (secret().length < 32 || (!local && !req.secure) || req.query.token !== undefined) {
    res.status(404).json({ message: "Not found" });
    return;
  }
  next();
};
export function authorize(allowCookie = true): RequestHandler {
  return (req, res, next) => {
    if (!canRead(req, allowCookie)) {
      res.status(404).json({ message: "Not found" });
      return;
    }
    next();
  };
}

type Entry = { last?: Report; pending?: Promise<Report> };
const cache = new Map<string, Entry>();
async function report(days: number, threads: boolean) {
  const key = days + "/" + threads;
  const entry: Entry = cache.get(key) ?? {};
  cache.set(key, entry);
  if (entry.last && Date.now() - entry.last.asOf < 10000) return { data: entry.last, stale: false };
  try {
    entry.pending ??= storage.report(days, threads).finally(() => {
      entry.pending = undefined;
    });
    entry.last = await entry.pending;
    return { data: entry.last, stale: false };
  } catch {
    if (entry.last && Date.now() - entry.last.asOf < 15 * 60000) return { data: entry.last, stale: true };
    return null;
  }
}

export function registerAdmin(app: Express) {
  const attempts = rateLimit({
    windowMs: 15 * 60000,
    limit: 8,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    message: "Много попыток входа. Повторите через 15 минут.",
  });
  app.use("/admin", adminHeaders);
  const ownForm: RequestHandler = (req, res, next) => {
    const origin = req.get("origin");
    if (
      (origin && origin !== req.protocol + "://" + req.get("host")) ||
      req.get("sec-fetch-site") === "cross-site"
    ) {
      res.sendStatus(403);
      return;
    }
    next();
  };
  app.post("/admin/login", ownForm, attempts, (req, res) => {
    if (!equal(req.body?.token)) {
      res.status(401).type("html").send(renderLogin(true, localMonitor && req.body?.page === "phone"));
      return;
    }
    for (const [id, until] of Array.from(sessions)) if (until <= Date.now()) sessions.delete(id);
    sessions.delete(getSession(req));
    if (sessions.size >= 32) sessions.delete(Array.from(sessions.keys())[0]);
    const id = randomBytes(32).toString("hex");
    sessions.set(id, Date.now() + ttl);
    res.cookie(cookie, id, {
      httpOnly: true,
      secure: req.secure,
      sameSite: "strict",
      maxAge: ttl,
      path: "/",
    });
    res.redirect(303, localMonitor && req.body?.page === "phone" ? "/admin/phone" : "/admin");
  });
  app.post("/admin/logout", ownForm, (req, res) => {
    sessions.delete(getSession(req));
    res.clearCookie(cookie, { path: "/", sameSite: "strict", httpOnly: true, secure: req.secure });
    res.redirect(303, "/admin");
  });
  const dashboard: RequestHandler = async (req, res) => {
    const days = [1, 7, 30, 90].find((d) => String(d) === req.query.days) ?? 30;
    const threads = req.query.source === "threads";
    try {
      const result = await report(days, threads);
      if (result) {
        const { data, stale } = result;
        if (req.query.format === "json") res.json({ ...data, stale, storage: storage.status() });
        else {
          let quota;
          try { if (process.env.DGIS_API_KEY) quota = getBudget().snapshot(); }
          catch { console.warn("Quota snapshot unavailable"); }
          res.type("html").send(renderStatsPage(data, stale, storage.status(),quota,localMonitor));
        }
        return;
      }
    } catch {
      console.warn("Dashboard temporarily unavailable");
    }
    res
      .set("Retry-After", "15")
      .status(503)
      .type("html")
      .send('<meta charset="utf-8">Данные временно недоступны. <a href="/admin">Повторить</a>');
  };
  app.get(
    "/admin",
    (req, res, next) => {
      if (canRead(req)) next();
      else res.type("html").send(renderLogin(false));
    },
    dashboard,
  );
  app.get("/api/stats", adminHeaders, authorize(), dashboard);
  if (localMonitor) {
    app.get("/admin/phone", (req, res) => {
      if (!canRead(req)) {
        if (req.query.format === "json") return res.sendStatus(404);
        return res.type("html").send(renderLogin(false, true));
      }
      const snapshot = phoneMonitor.snapshot();
      if (req.query.format === "json") return res.json(snapshot);
      res.type("html").send(renderPhonePage(snapshot));
    });
  }
  app.use("/admin", (_req, res) => {
    res.sendStatus(404);
  });
}
