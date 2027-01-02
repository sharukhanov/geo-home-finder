import test from "node:test";
import assert from "node:assert/strict";
import { mapResource } from "../server/phone-map";
import { fetchMap } from "../client/src/pilot/mapResource";

test("Мобильная карта запрашивает только ресурсы заданных форматов", () => {
  assert.equal(mapResource("/styles/dark"), "application/json");
  assert.equal(mapResource("/planet"), "application/json");
  assert.equal(mapResource("/planet/build_01/14/9899/5100.pbf"), "application/octet-stream");
  assert.equal(mapResource("/fonts/Noto%20Sans%20Bold/0-255.pbf"), "application/octet-stream");
  assert.equal(mapResource("/sprites/ofm_f384/ofm@2x.png"), "image/png");
  assert.equal(mapResource("/natural_earth/ne2sr/4/8/5.png"), "image/png");
  for (const path of ["/other", "/planet/build_01/14/16384/5100.pbf", "/styles/dark.js",
    "/planet/build_01/15/1/1.pbf", "/planet/build_01/14/0/1.png", "/fonts/unknown/0-255.pbf"])
    assert.equal(mapResource(path), undefined);
});

test("Отмена загрузки карты останавливает запрос, в том числе при чтении тела", async (t) => {
  const parent = new AbortController();
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    calls++;
    return { ok: true, signal: init.signal };
  });
  const read = async (res: Response) => {
    parent.abort();
    return (res as unknown as { signal: AbortSignal }).signal.aborted;
  };
  assert.equal(await fetchMap("/planet", parent.signal, read), true);
  await assert.rejects(fetchMap("/planet", parent.signal, read), { name: "AbortError" });
  assert.equal(calls, 1);
});
