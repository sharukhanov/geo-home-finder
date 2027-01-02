import type { Request, RequestHandler } from "express";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const phone = process.env.FATERA_PHONE_PREVIEW === "1";
export const publicMode = process.env.NODE_ENV === "production" && !phone;
if (
  phone &&
  (process.env.ADMIN_TOKEN ||
    process.env.DGIS_API_KEY ||
    process.env.DATABASE_URL ||
    process.env.DATA_DIR ||
    !/^(127\.|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(process.env.HOST ?? ""))
) {
  throw Error("Phone preview requires a private interface and no secrets or persistent storage");
}
const key = process.env.MAP_SESSION_SECRET?.trim();
if (
  publicMode &&
  (!key || key.length < 32 || key === process.env.ADMIN_TOKEN || key === process.env.DGIS_API_KEY)
)
  throw Error("Configure an independent MAP_SESSION_SECRET with at least 32 characters");
const secret = key || randomBytes(32);
const sign = (value: string) => createHmac("sha256", secret).update(value).digest();
const identities = new WeakMap<Request, string>();
export const owner = (req: Request) => identities.get(req)!;
const lifetime = 30 * 86400_000;
const cookie = publicMode ? "__Host-fatera_map" : "fatera_map";

export const mapSession: RequestHandler = (req, res, next) => {
  if (req.path === "/feedback" && req.method === "GET") return next();
  res.set("Cache-Control", "private, no-store");
  if (publicMode && !req.secure) return res.sendStatus(403);
  if (req.query.userId !== undefined || req.body?.userId !== undefined)
    return res.status(400).json({ message: "Обновите страницу" });
  const origin = req.get("origin");
  if (
    req.get("sec-fetch-site") === "cross-site" ||
    (origin && origin !== req.protocol + "://" + req.get("host"))
  )
    return res.sendStatus(403);
  let token =
    req.headers.cookie
      ?.split(/;\s*/)
      .find((x) => x.startsWith(cookie + "="))
      ?.slice(cookie.length + 1) || "";
  const parts = token.split(".");
  if (
    !/^\d{13}\.[a-f0-9]{64}\.[a-f0-9]{64}$/.test(token) ||
    Number(parts[0]) <= Date.now() ||
    !timingSafeEqual(sign(parts[0] + "." + parts[1]), Buffer.from(parts[2], "hex"))
  ) {
    if (req.method !== "GET" || req.path !== "/attraction-points")
      return res.status(401).json({ message: "Сеанс завершён. Обновите страницу." });
    const value = Date.now() + lifetime + "." + randomBytes(32).toString("hex");
    token = value + "." + sign(value).toString("hex");
    res.cookie(cookie, token, {
      httpOnly: true,
      secure: publicMode,
      sameSite: "strict",
      path: "/",
      maxAge: lifetime,
    });
  }
  identities.set(req, createHash("sha256").update(token).digest("hex"));
  next();
};

export function publicRecord<T extends { userId: string }>({ userId, ...rest }: T) {
  return rest;
}
