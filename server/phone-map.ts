import type { Express } from "express";
import rateLimit from "express-rate-limit";

// A phone on the LAN may not be able to reach the map host directly.
// Never accept an upstream URL, cookies, headers or query parameters from the client.
export function mapResource(path: string) {
  if (path === "/styles/dark" || path === "/planet") return "application/json";
  if (/^\/fonts\/Noto%20Sans%20(?:Regular|Bold)\/\d{1,5}-\d{1,5}\.pbf$/.test(path))
    return "application/octet-stream";
  if (/^\/sprites\/ofm_[a-z0-9]{1,16}\/ofm(?:@2x)?\.(?:json|png)$/.test(path))
    return path.endsWith(".json") ? "application/json" : "image/png";
  const tile = /^\/(planet\/[a-zA-Z0-9_-]{1,48}|natural_earth\/ne2sr)\/(\d{1,2})\/(\d{1,5})\/(\d{1,5})\.(pbf|png)$/.exec(path);
  if (!tile) return;
  const vector = tile[1].startsWith("planet/");
  const zoom = Number(tile[2]);
  if (zoom > (vector ? 14 : 6) || Number(tile[3]) >= 2 ** zoom || Number(tile[4]) >= 2 ** zoom) return;
  if (tile[5] === (vector ? "pbf" : "png")) return vector ? "application/octet-stream" : "image/png";
}

export function registerPhoneMap(app: Express) {
  let pending = 0;
  app.use("/preview-map", rateLimit({ windowMs: 60000, limit: 600 }), async (req, res) => {
    const mime = mapResource(req.path);
    if (!mime || req.method !== "GET" || req.url !== req.path) return res.sendStatus(404);
    if (pending >= 32) return res.sendStatus(503);
    pending++;
    try {
      const response = await fetch("https://tiles.openfreemap.org" + req.path, {
        redirect: "error", signal: AbortSignal.timeout(10000),
      });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        return res.sendStatus(502);
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      const reader = response.body.getReader();
      while (true) {
        const { done, value: chunk } = await reader.read();
        if (done) break;
        size += chunk.length;
        if (size > 4 * 1024 * 1024) {
          await reader.cancel();
          return res.sendStatus(502);
        }
        chunks.push(chunk);
      }
      res.set("Cache-Control", "private, max-age=300").type(mime).send(Buffer.concat(chunks));
    } catch {
      res.sendStatus(502);
    } finally {
      pending--;
    }
  });
}
