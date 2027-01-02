// Serving the built client, and the log helper.
//
// Deliberately free of any dependency on vite: this module is what production
// loads. The dev-server half lives in ./vite.ts, which imports the vite
// package and is only reachable in development — importing the two together
// made the production bundle require a build tool that the image had pruned,
// and the container died on start.

import { phone } from "./map-session";
import { registerPhoneMap } from "./phone-map";
import express, { type Express } from "express";
import fs from "fs";
import path from "path";

export function log(message: string, source = "express") {
  const formattedTime = new Date().toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });

  console.log(`${formattedTime} [${source}] ${message}`);
}

export function imageOrigin(
  host: string | undefined,
  secure: boolean,
  configured = process.env.PUBLIC_ORIGIN,
) {
  if (configured) {
    try {
      const url = new URL(configured);
      if (["http:", "https:"].includes(url.protocol)) return url.origin;
    } catch {
      /* Keep the relative image for invalid configuration. */
    }
    return "";
  }
  if (!host || !/^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(host)) return "";
  return (secure ? "https://" : "http://") + host;
}

export function serveStatic(app: Express) {
  const distPath = path.resolve(import.meta.dirname, "public");

  if (!fs.existsSync(distPath)) {
    throw new Error(`Could not find the build directory: ${distPath}, make sure to build the client first`);
  }

  if (phone) registerPhoneMap(app);
  app.use(express.static(distPath, { index: false }));

  // Social crawlers ignore a relative og:image, and the deployed hostname is
  // not known at build time (it has already changed once), so the absolute URL
  // is filled in per request from the host we were actually reached on.
  const page = fs.readFileSync(path.resolve(distPath, "index.html"), "utf-8");
  const template = phone ? page.replace("<head>", '<head><meta name="fatera-phone-map" content="local">') : page;

  app.use("*", (req, res) => {
    const origin = imageOrigin(req.get("host"), req.secure);
    const html = origin ? template.replaceAll('content="/og.png"', `content="${origin}/og.png"`) : template;
    res.type("html").send(html);
  });
}
