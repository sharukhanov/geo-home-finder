import test from "node:test";
import assert from "node:assert/strict";
import { aggregate, normalizeEvent, type RecordRow } from "../server/analytics";

test("Отдельные браузеры, дата первого визита, зрелые когорты и просмотры примера", () => {
  const now = Date.parse("2026-12-30T12:00Z");
  const rows: RecordRow[] = [];
  function event(
    userId: string,
    ago: number,
    name = "open",
    target?: string,
    demo = false,
    source = "Threads",
  ) {
    rows.push({
      userId,
      name,
      source,
      createdAt: new Date(now - ago * 86400000),
      props: JSON.stringify({ v: 2, target, demo }),
    });
  }
  event("older", 100);
  event("one", 40);
  event("one", 40, "view", "example");
  event("one", 40, "click", "example");
  event("one", 40, "click", "example");
  event("one", 40, "demo_zone", undefined, true);
  event("one", 40, "place_added");
  event("one", 40, "zone_empty");
  event("one", 40, "zone_shown");
  event("one", 40, "click", "amenities");
  event("one", 39);
  event("one", 33);
  event("one", 10);
  event("two", 8);
  event("two", 8, "view", "example");
  event("two", 8, "zone_shown", undefined, true);
  event("two", 8, "zone_empty");
  event("new", 1);
  event("older", 0);
  event("new", 0);
  event("tg", 0, "open", undefined, false, "Telegram");
  const r = aggregate(rows, 90, true, now);
  assert.equal(r.visitors, 4);
  assert.equal(r.newVisitors, 3);
  assert.equal(r.returning, 3);
  assert.deepEqual(r.activeDays, [2, 1, 1]);
  assert.deepEqual(r.funnel, [4, 1, 1, 1]);
  assert.equal(r.success, 1);
  assert.equal(r.empty, 2);
  assert.equal(r.demoResults, 1);
  assert.deepEqual(r.targets[0], { target: "example", demo: false, views: 2, clicked: 1, hits: 2 });
  assert.deepEqual(r.retention, [
    { offset: 1, eligible: 2, returned: 1 },
    { offset: 7, eligible: 2, returned: 1 },
    { offset: 30, eligible: 1, returned: 1 },
  ]);
  assert.equal(aggregate(rows, 1, false, now).visitors, 3);
});

test("Аналитика удаляет свободный текст и не принимает произвольные действия", () => {
  const input = {
    name: "click" as const,
    userId: "web",
    source: "unknown/path",
    props: JSON.stringify({ v: 2, target: "coffee", demo: false, address: "street" }),
  };
  const clean = normalizeEvent(input)!;
  assert.equal(clean.source, "Другой");
  assert.doesNotMatch(clean.props!, /street/);
  assert.equal(normalizeEvent({ ...input, props: '{"v":2,"demo":false,"target":"xyz"}' }), null);
  assert.equal(normalizeEvent({ ...input, props: "{" }), null);
});

test("Перезагрузка в тот же день не считается повторным днём", () => {
  const now = Date.parse("2027-01-02T12:00Z");
  const rows = [0, 1, 2].map((n) => ({
    userId: "one",
    name: "open",
    props: '{"v":2,"demo":false}',
    createdAt: new Date(now - 3000 + n),
  }));
  const result = aggregate(rows, 7, false, now);
  assert.equal(result.visitors, 1);
  assert.equal(result.opens, 3);
  assert.equal(result.returning, 0);
  assert.deepEqual(result.activeDays, [1, 0, 0]);
});
