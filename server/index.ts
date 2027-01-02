import express, { type Request, Response, NextFunction } from "express";
import { registerRoutes } from "./routes";
import { serveStatic, log } from "./static";
import { ensureSchema } from "./db";

import { getBudget } from "./providers/budget";
import { publicMode } from "./map-session";
import { privacyPage } from "./privacy";
import { flushStorage,storage } from "./storage-instance";

const app = express();
app.disable("x-powered-by");
// Railway terminates TLS in front of us, so the client IP arrives in
// X-Forwarded-For. Without this every visitor looks like the proxy and would
// share a single rate-limit bucket.
app.set("trust proxy", process.env.TRUST_PROXY_HOPS === "1" ? 1 : false);
app.use(express.json({ limit: "100kb" }));
app.use(express.urlencoded({ extended: false }));

// Baseline hardening. Cheap, and it closes the obvious browser-side attacks:
// framing the site to trick a click, and browsers guessing content types.
app.use((_req, res, next) => {
  const dev = app.get("env") === "development";
  res.setHeader(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
      "form-action 'self'",
      "style-src 'self' 'unsafe-inline'",
      "worker-src 'self' blob:",
      "img-src 'self' https: data: blob:",
      "font-src 'self' data:",
      "connect-src 'self' https://*.openfreemap.org https://*.openstreetmap.org" + (dev ? " ws: wss:" : ""),
      "script-src 'self'" + (dev ? " 'unsafe-inline'" : ""),
    ].join("; "),
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "geolocation=(self), microphone=(), camera=()");
  next();
});

// Somewhere for the host to check the service is alive without a full page load.
app.get("/healthz", (_req, res) => res.json({ ok: true }));

app.use((req, res, next) => {
  const start = Date.now();
  const path = req.path;
  // Never log addresses, response payloads, query strings or browser IDs.
  res.on("finish", () => {
    if (path.startsWith("/api")) {
      log(`${req.method} ${req.route?.path ?? "/api"} ${res.statusCode} in ${Date.now() - start}ms`);
    }
  });
  next();
});

(async () => {
  if (process.env.DATABASE_URL) {
    try {
      await ensureSchema();
      log("database schema ready");
    } catch (err) {
      throw Error("Database schema init failed");
    }
  } else if (process.env.DATA_DIR) {
    // No database, but the host gave us a folder that survives restarts, so the
    // JSON snapshot in storage-instance.ts takes over. It logs what it loaded.
    log(`no DATABASE_URL — storing data in ${process.env.DATA_DIR}`);
  }
  // With neither, storage-instance.ts already warned about memory-only mode.

  if(publicMode && !process.env.PRIVACY_OPERATOR?.trim()) throw Error("Configure PRIVACY_OPERATOR");
  if(process.env.DGIS_API_KEY) getBudget();
  await storage.purgeExpired();
  setInterval(()=>void storage.purgeExpired().catch(()=>console.error("Retention sweep failed")),3600000).unref();
  app.get("/privacy",(_req,res)=>res.type("html").send(privacyPage()));
  const server = await registerRoutes(app);

  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    const status = err.status || err.statusCode || 500;
    const message = status >= 500 ? "Сервис временно недоступен" : "Проверьте данные запроса";

    // Log and respond. Re-throwing here used to escape the handler after the
    // response was already sent, which could take the process down — one bad
    // request repeated was effectively a self-inflicted outage.
    console.error("Unhandled request error:", status);
    if (!res.headersSent) {
      res.status(status).json({ message });
    }
  });

  // importantly only setup vite in development and after
  // setting up all the other routes so the catch-all route
  // doesn't interfere with the other routes
  if (app.get("env") === "development") {
    // Loaded on demand so the production bundle never references vite.
    const { setupVite } = await import("./vite");
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  let stopping = false;
  function shutdown() {
    if (stopping) return;
    stopping = true;
    const timeout = setTimeout(() => server.closeAllConnections(), 6000);
    timeout.unref();
    server.close(async () => {
      clearTimeout(timeout);
      try {
        await flushStorage();
        process.exit(0);
      } catch {
        console.error("Storage flush failed");
        process.exit(1);
      }
    });
  }
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  // ALWAYS serve the app on the port specified in the environment variable PORT
  // Other ports are firewalled. Default to 5000 if not specified.
  // this serves both the API and the client.
  // It is the only port that is not firewalled.
  const port = parseInt(process.env.PORT || "5000", 10);
  server.listen(
    {
      port,
      host: process.env.HOST ?? "0.0.0.0",
    },
    () => {
      log(`serving on port ${port}`);
    },
  );
})();
