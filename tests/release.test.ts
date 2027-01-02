import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Budget, guardedFetch } from "../server/providers/budget";
import { ProviderLimitError } from "../server/providers/types";
import { privacyPage } from "../server/privacy";

for (const key of ["DATABASE_URL", "DATA_DIR", "DGIS_API_KEY", "NODE_ENV", "DGIS_LIMIT_ROUTING"])
  delete process.env[key];

test("Лимиты атомарны, общий бюджет переживает перезапуск, новый период задаётся явно", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "quota-"));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
    delete process.env.DGIS_LIMIT_TOTAL;
    delete process.env.DGIS_LIMIT_PLACES;
  });
  const file = join(dir, "usage.sqlite");
  process.env.DGIS_LIMIT_TOTAL = "2";
  process.env.DGIS_LIMIT_PLACES = "1";
  const first = new Budget(file, "first");
  first.reserve("places");
  assert.throws(() => first.reserve("places"), ProviderLimitError);
  first.close();
  const next = new Budget(file, "first");
  assert.throws(() => next.reserve("places"), ProviderLimitError);
  next.reserve("routing");
  assert.throws(() => next.reserve("geocoder"), ProviderLimitError);
  assert.equal(next.snapshot().find((row) => row.name === "total")?.used, 2);
  next.close();
  const fresh = new Budget(file, "next");
  fresh.reserve("places");
  fresh.close();
});

test("Очередь ограничена, после трёх ошибок временно блокируется только затронутый API", async () => {
  let active = 0,
    peak = 0,
    calls = 0;
  const jobs = Array.from({ length: 110 }, () =>
    guardedFetch("routing", async () => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active--;
      return new Response();
    }),
  );
  const results = await Promise.allSettled(jobs);
  assert.equal(peak, 8);
  assert.equal(results.filter((x) => x.status === "rejected").length, 2);
  const fail = () =>
    guardedFetch("routing", async () => {
      calls++;
      return new Response(null, { status: 503 });
    });
  await fail();
  await fail();
  await fail();
  await assert.rejects(fail, ProviderLimitError);
  assert.equal(calls, 3);
  assert.equal((await guardedFetch("geocoder", async () => new Response())).status, 200);
});

test("Сроки хранения точек, производных зон, отзывов и статистики в файловом снимке", async (t) => {
  const { FileStorage } = await import("../server/file-storage");
  const dir = mkdtempSync(join(tmpdir(), "retention-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "map.json");
  const db = new FileStorage(file);
  const userId = "fixture";
  const p = await db.createAttractionPoint({
    userId,
    name: "Тест",
    type: "work",
    address: "Тест",
    latitude: 55,
    longitude: 37,
    arrivalHour: 9,
    transport: "walking",
    travelTimeMinutes: 15,
  });
  await db.createZone({
    userId,
    pointId: p.id,
    centerLatitude: 55,
    centerLongitude: 37,
    radiusMeters: 5,
    zoneType: "ideal",
  });
  await db.createFeedback({ userId, rating: "like" });
  await db.createEvent({ userId, name: "open" });
  const state = () => JSON.parse(readFileSync(file, "utf8"));
  await db.purgeExpired(Date.now() + 29 * 86400000);
  await db.save();
  assert.equal(state().points.length, 1);
  await db.purgeExpired(Date.now() + 31 * 86400000);
  await db.save();
  for (const key of ["points", "zones", "feedback"]) assert.deepEqual(state()[key], []);
  assert.equal(state().events.length, 1);
  await db.purgeExpired(Date.now() + 91 * 86400000);
  await db.save();
  assert.deepEqual(state().events, []);
});

test("Политика содержит контакт и выводит имя оператора только как текст", () => {
  process.env.PRIVACY_OPERATOR = "<Тест>";
  assert.ok(privacyPage().includes("&lt;Тест&gt;"));
  assert.ok(privacyPage().includes("https://t.me/sharukhanov"));
  delete process.env.PRIVACY_OPERATOR;
});
