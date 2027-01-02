// Run from the repository root after npm run build. No target URL, production
// environment, real key, visitor data or remote routing requests are accepted.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { monitorEventLoopDelay } from "node:perf_hooks";

const base = "http://127.0.0.1:5197";
const demoKey = "fixture-only-provider-key-never-used";
let savedCookie;
const admin = "fixture-only-admin-token-never-used";

async function simulatedServer() {
  let outage = false;
  let iso = 0,
    places = 0,
    current = 0,
    peak = 0,
    peakRSS = 0;
  const delay = monitorEventLoopDelay({ resolution: 10 });
  delay.enable();
  setInterval(() => {
    peakRSS = Math.max(peakRSS, process.memoryUsage().rss);
  }, 50).unref();
  process.on("message", (command) => {
    if (command === "outage") outage = true;
    if (command === "recover") outage = false;
    process.send({
      iso,
      places,
      peak,
      peakRSSMiB: Math.round(peakRSS / 1048576),
      maxLoopMs: Math.round(delay.max / 1e6),
    });
  });
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === "catalog.api.2gis.com") {
      places++;
      await sleep(20);
      return Response.json({ result: { items: [{ name: "Тестовый район" }] } });
    }
    assert.equal(url.pathname, "/isochrone/2.0.0");
    const {
      start: { lat, lon },
    } = JSON.parse(init.body);
    iso++;
    peak = Math.max(peak, ++current);
    await sleep(120);
    current--;
    if (outage) return new Response(null, { status: 503 });
    const coords = Array.from({ length: 192 }, (_, i) => {
      const a = (i * Math.PI) / 96;
      return [(lon + 0.07 * Math.cos(a)).toFixed(7), (lat + 0.04 * Math.sin(a)).toFixed(7)].join(" ");
    });
    coords.push(coords[0]);
    return Response.json({ isochrones: [{ geometry: "POLYGON((" + coords.join(",") + "))" }] });
  };
  await import(pathToFileURL(join(process.cwd(), "dist/index.js")));
}

async function start(dir) {
  const child = fork(new URL(import.meta.url), ["fixture"], {
    env: {
      NODE_ENV: "production",
      PORT: "5197",
      HOST: "127.0.0.1",
      DATA_DIR: dir,
      PRIVACY_OPERATOR: "Test",
      PRIVACY_CONTACT: "test@example.invalid",
      TRUST_PROXY_HOPS: "1",
      MAP_SESSION_SECRET: "fixture-session-only-not-a-real-secret",
      DGIS_LIMIT_ISOCHRONE: "1000",
      DGIS_LIMIT_TOTAL: "2000",
      ADMIN_TOKEN: admin,
      DGIS_API_KEY: demoKey,
    },
    execArgv: [],
    silent: true,
  });
  const done = once(child, "exit");
  const ready = new Promise((resolve, reject) => {
    child.stdout.on("data", (chunk) => {
      if (chunk.toString().includes("serving on port 5197")) resolve();
    });
    child.stderr.on("data", (chunk) => process.stderr.write(chunk));
    child.once("exit", () => reject(Error("Fixture did not start. Port 5197 must be free.")));
  });
  const deadline = setTimeout(() => child.kill("SIGTERM"), 120000);
  deadline.unref();
  await ready;
  return {
    async counters(command = "stats") {
      const msg = once(child, "message");
      child.send(command);
      return (await msg)[0];
    },
    async stop() {
      child.kill("SIGTERM");
      const [code] = await done;
      clearTimeout(deadline);
      assert.equal(code, 0);
    },
  };
}

const percentile = (values, p) => values.slice().sort((a, b) => a - b)[Math.ceil(values.length * p) - 1];
async function batch(label, count, concurrency, journey, expectedLimit = 0) {
  const times = [],
    calcs = [],
    visits = [],
    statuses = {};
  let next = 0,
    limited = 0,
    failures = 0;
  const start = performance.now();
  async function request(path, data, status = 200, pointsExpected, jar = {}) {
    const t = performance.now();
    const res = await fetch(base + path, {
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: { "Content-Type": "application/json", "X-Forwarded-Proto": "https", cookie: jar.cookie || "" },
      ...(data ? { method: "POST", body: JSON.stringify(data) } : {}),
    });
    if (res.headers.has("set-cookie")) jar.cookie = res.headers.get("set-cookie").split(";")[0];
    const text = await res.text();
    const ms = performance.now() - t;
    statuses[res.status] = (statuses[res.status] ?? 0) + 1;
    times.push(ms);
    if (res.status === 429 && path === "/api/zones/calculate") {
      limited++;
      return;
    }
    assert.equal(res.status, status, path);
    if (path === "/api/zones/calculate") {
      calcs.push(ms);
      const result = JSON.parse(text);
      assert.equal(result.mode, "isochrone");
      assert.ok(result.optimalArea?.coordinates.length);
      assert.equal(result.isochrones.length, pointsExpected);
      assert.equal(result.districts.length, 1);
    }
    if (path === "/api/attraction-points" && !data) {
      assert.deepEqual(JSON.parse(text), []);
      for (const flag of ["HttpOnly", "Secure", "SameSite=Strict", "__Host-fatera_map="])
        assert.ok(res.headers.get("set-cookie").includes(flag));
    }
  }
  async function visit(i) {
    const jar = {},
      visitor = randomUUID();
    const event = (name, target) =>
      request(
        "/api/events",
        { userId: visitor, name, source: "Threads", props: JSON.stringify({ v: 2, demo: false, target }) },
        204,
      );
    await request("/?utm_source=threads");
    await Promise.all([
      request("/api/pilot/capabilities"),
      request("/api/attraction-points", undefined, 200, undefined, jar),
      event("open"),
    ]);
    if (!journey) return;
    savedCookie ??= jar.cookie;
    for (const n of [1, 2]) {
      await request(
        "/api/attraction-points",
        {
          name: "Точка " + n,
          address: "Тест",
          type: "work",
          transport: "driving",
          latitude: 55.74 + 0.01 * n,
          longitude: 37.5 + i * 0.0001,
          travelTimeMinutes: 30,
          arrivalHour: 9,
        },
        201,
        undefined,
        jar,
      );
      await event("place_added");
      await request("/api/zones/calculate", {}, 200, n, jar);
    }
  }
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < count) {
        const i = next++,
          t = performance.now();
        try {
          await visit(i);
        } catch (e) {
          if (++failures === 1) console.error(e.message.slice(0, 120));
        }
        visits.push(performance.now() - t);
      }
    }),
  );
  const seconds = (performance.now() - start) / 1000;
  console.log(
    JSON.stringify({
      label,
      count,
      concurrency,
      requests: times.length,
      statuses,
      failures,
      seconds: +seconds.toFixed(2),
      rps: Math.round(times.length / seconds),
      p95ms: Math.round(percentile(times, 0.95)),
      p99ms: Math.round(percentile(times, 0.99)),
      visitP95ms: Math.round(percentile(visits, 0.95)),
      calcP95ms: calcs.length ? Math.round(percentile(calcs, 0.95)) : null,
    }),
  );
  assert.equal(failures, 0);
  assert.equal(limited, expectedLimit);
}

async function assets() {
  const paths = readdirSync("dist/public/assets").filter((name) => /\.(js|css)$/.test(name));
  assert.ok(paths.length > 1);
  const sizes = new Map(paths.map((name) => [name, readFileSync(join("dist/public/assets", name)).length]));
  let bytes = 0;
  const times = [];
  await Promise.all(
    Array.from({ length: 10 }, async () => {
      for (let i = 0; i < 4; i++) {
        const start = performance.now();
        await Promise.all(
          paths.map(async (path) => {
            const res = await fetch(base + "/assets/" + path, {
              redirect: "error",
              signal: AbortSignal.timeout(15000),
            });
            assert.equal(res.status, 200);
            const size = (await res.arrayBuffer()).byteLength;
            assert.equal(size, sizes.get(path));
            bytes += size;
          }),
        );
        times.push(performance.now() - start);
      }
    }),
  );
  console.log(
    "Asset bundles",
    times.length,
    "requests",
    times.length * paths.length,
    "bytes",
    bytes,
    "p95 ms",
    Math.round(percentile(times, 0.95)),
  );
}

async function main() {
  const files = readdirSync("dist/public", { recursive: true, withFileTypes: true }).filter((f) =>
    f.isFile(),
  );
  for (const file of files) {
    assert.ok(!file.name.endsWith(".map") && !file.name.startsWith("."));
    const bytes = readFileSync(join(file.parentPath, file.name));
    for (const word of [demoKey, admin, "DGIS_API_KEY", "ADMIN_TOKEN"])
      assert.ok(!bytes.includes(word), file.name);
  }
  const dir = mkdtempSync(join(tmpdir(), "fatera-local-test-"));
  try {
    const fixture = await start(dir);
    try {
      const headers = { "X-Forwarded-Proto": "https" };
      for (const path of ["/api/stats", "/api/feedback", "/api/diag", "/api/admin/quota"]) {
        const res = await fetch(base + path, { headers });
        assert.equal(res.status, 404);
        assert.match(res.headers.get("cache-control"), /no-store/);
        await res.text();
      }
      const login = await fetch(base + "/admin", { headers });
      assert.match(await login.text(), /Ключ администратора/);
      assert.match(login.headers.get("content-security-policy"), /frame-ancestors 'none'/);
      assert.ok(!login.headers.has("x-powered-by"));
      console.log("Public assets and anonymous access checks passed");
      await batch("opening", 100, 10, false);
      await batch("opening", 500, 50, false);
      await batch("opening", 500, 100, false);
      await batch("two points", 20, 5, true);
      await batch("two points", 60, 20, true);
      await batch("two points", 100, 50, true);
      await batch("IP limit", 30, 10, true, 20);
      console.log(await fixture.counters());
      assert.equal((await fetch(base + "/healthz")).status, 200);
    } finally {
      await fixture.stop();
    }
    const state = JSON.parse(readFileSync(join(dir, "fatera.json"), "utf8"));
    assert.equal(state.points.length, 420);
    assert.equal(state.events.length, 1730);
    const again = await start(dir);
    try {
      const headers = { "X-Forwarded-Proto": "https", Authorization: "Bearer " + admin };
      const quota = await (await fetch(base + "/api/admin/quota", { headers })).json();
      assert.equal(quota.find((x) => x.name === "isochrone").used, 600);
      assert.equal(quota.find((x) => x.name === "places").used, 400);
      assert.equal(quota.find((x) => x.name === "total").used, 1000);
      const response = await fetch(base + "/api/stats?format=json&source=threads", { headers });
      const report = await response.json();
      assert.equal(report.visitors, 1310);
      assert.equal(report.funnel[1], 210);
      await assets();
      const recalc = async () => {
        const res = await fetch(base + "/api/zones/calculate", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Forwarded-Proto": "https", cookie: savedCookie },
          body: "{}",
          signal: AbortSignal.timeout(15000),
        });
        const data = await res.json();
        return { status: res.status, mode: data.mode, optimal: !!data.optimalArea };
      };
      await again.counters("outage");
      const offline = await recalc();
      console.log("Simulated outage", offline);
      assert.equal(offline.status, 503);
      assert.equal(offline.optimal, false);
      await again.counters("recover");
      const restored = await recalc();
      console.log("Routing recovery", restored);
      assert.equal(restored.mode, "isochrone");
      assert.ok(restored.optimal);
      console.log(
        "Restart OK",
        report.visitors,
        "visitors",
        state.points.length,
        "points",
        state.events.length,
        "events",
      );
    } finally {
      await again.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
if (process.argv[2] === "fixture" && process.send) await simulatedServer();
else await main();
