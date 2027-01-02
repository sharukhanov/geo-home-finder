import test from "node:test";
import assert from "node:assert/strict";
import { PhoneMonitor } from "../server/phone-metrics";
import { renderPhonePage } from "../server/stats-page";

test("Мобильная проверка разделяет открытия, уникальные нажатия и повторы", () => {
  const monitor = new PhoneMonitor();
  const now = Date.now();
  const id = "a".repeat(32);
  function send(name: string, target?: string, demo = false, userId = id) {
    return monitor.record({
      name, userId, source: "private-address",
      props: JSON.stringify({ v: 2, target, demo, address: "private-address" }),
    }, now);
  }
  assert.ok(send("open"));
  assert.ok(send("view", "help"));
  assert.ok(send("click", "help"));
  assert.ok(send("open"));
  assert.ok(send("click", "help"));
  assert.ok(send("click", "zones", true));
  assert.ok(send("open", undefined, false, "b".repeat(32)));
  assert.equal(send("click", "unknown"), false);
  assert.equal(send("open", undefined, false, "wrong-id"), false);
  const snapshot = monitor.snapshot(now);
  const { report, recent } = snapshot;
  assert.equal(report.visitors, 2);
  assert.equal(report.opens, 3);
  assert.equal(report.returning, 0);
  const help = report.targets.find(t => t.target === "help")!;
  assert.deepEqual([help.views, help.clicked, help.hits], [1, 1, 2]);
  assert.equal(recent.length, 6);
  assert.equal(recent[1].demo, true);
  assert.equal(recent[1].target, "zones");
  assert.doesNotMatch(JSON.stringify(snapshot), /private-address|userId|a{32}/);
  const html = renderPhonePage(snapshot);
  assert.match(html, /Как это работает/);
  assert.match(html, /http-equiv="refresh" content="5"/);
  assert.deepEqual(monitor.snapshot(now + 7200000).recent, []);
  assert.equal(monitor.snapshot(now + 7200000).report.visitors, 0);
});
