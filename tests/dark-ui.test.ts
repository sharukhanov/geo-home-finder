import { journeyKey } from "../shared/journey";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  inZone,
  routeVerdict,
  sameDestination,
  relevantPlaces,
  containedPoint,
  distanceLabel,
  examples,
  previewArea,
  previewMinutes,
  suggestions,
} from "../client/src/pilot/model";

test("Два лимита по 10 минут. Пешая зона внутри автомобильной, сохранились оба контура", () => {
  const walk = {
    ...examples[0],
    latitude: 55.75,
    longitude: 37.6,
    transport: "walking",
    travelTimeMinutes: 10,
  };
  const drive = {
    ...examples[1],
    latitude: 55.73,
    longitude: 37.6,
    transport: "driving",
    travelTimeMinutes: 10,
  };
  const points = [walk, drive];
  const result = previewArea(points);
  assert.equal(result.isochrones.length, 2);
  assert.ok(result.optimalArea);
  assert.equal(distanceLabel(walk), "750 м");
  assert.equal(distanceLabel(drive), "3,5 км");
  assert.equal(containedPoint(points), walk);
  assert.equal(containedPoint([drive, walk]), walk);
  const partial = [walk, { ...drive, travelTimeMinutes: 5 }];
  assert.ok(previewArea(partial).optimalArea);
  assert.equal(containedPoint(partial), undefined);
  assert.equal(containedPoint([walk]), undefined);
});

test("Демонстрация пересекается, изменение лимита перестраивает область", () => {
  const area = previewArea(examples);
  assert.ok(area.optimalArea);
  assert.notDeepEqual(
    area.optimalArea,
    previewArea(examples.map((p) => ({ ...p, travelTimeMinutes: 40 }))).optimalArea,
  );
  assert.equal(
    previewArea(examples.map((p) => ({ ...p, travelTimeMinutes: 5, transport: "walking" }))).optimalArea,
    null,
  );
  assert.equal(previewArea([]).optimalArea, null);
});
test("Время по прямой зависит от транспорта и расстояния", () => {
  const p = examples[0],
    from = suggestions("МГУ")[0];
  assert.ok(previewMinutes(p, from) < previewMinutes({ ...p, transport: "walking" }, from));
  assert.equal(previewMinutes(p, suggestions("Москва сити")[0]), 0);
  assert.equal(suggestions("55.7, 37.6")[0].latitude, 55.7);
  assert.equal(suggestions("91, 37.6").length, 0);
});

test("Проверка адреса учитывает отверстия и отдельные участки", () => {
  const box = (a: number, b: number) => [
    [a, a],
    [a, b],
    [b, b],
    [b, a],
    [a, a],
  ];
  const area = { type: "MultiPolygon" as const, coordinates: [[box(0, 8), box(1, 3)], [box(10, 12)]] };
  const contains = (n: number) => inZone(area, { latitude: n, longitude: n, displayName: "Проверка" });
  assert.deepEqual([2, 4, 9, 11].map(contains), [false, true, false, true]);
});
test("Маршрут важнее контура, отсутствие данных не означает превышения", () => {
  const points = examples.map((p, i) => ({ ...p, travelTimeMinutes: [15, 45, 20][i] }));
  const check = (inside: boolean, ...times: (number | null)[]) =>
    routeVerdict(
      points,
      times.map((minutes, i) => ({ pointId: points[i].id, minutes })),
      inside,
    );
  const over = check(true, 17, 41, 13);
  assert.equal(over.verdict, "over");
  assert.equal(over.mismatch, true);
  assert.equal(over.good, 2);
  assert.equal(check(false, 15, 45, 20).mismatch, true);
  assert.equal(check(true, 13, 38, 19).verdict, "ok");
  const partial = check(true, 13, null, 19);
  assert.equal(partial.known, 2);
  assert.equal(partial.verdict, "unknown");
  assert.equal(partial.mismatch, false);
  assert.equal(check(true, 17, null, 19).verdict, "over");
  assert.equal(check(true).verdict, "unknown");
});
test("Название и порядок не меняют расчёт, разные цели по одному адресу допустимы", () => {
  const a = examples[0],
    b = { ...a, id: 0 };
  assert.ok(sameDestination(a, b));
  assert.ok(!sameDestination(a, { ...b, name: "Учёба" }));
  assert.ok(!sameDestination(a, { ...b, arrivalHour: 10 }));
  assert.equal(
    journeyKey(examples),
    journeyKey([...examples].reverse().map((p) => ({ ...p, name: "Новое" }))),
  );
  assert.notEqual(journeyKey([a]), journeyKey([{ ...a, transport: "walking" }]));
});
test("Поиск отбрасывает нерелевантный город и отдаёт приоритет выбранному", () => {
  const items = ["Москва", "Москва, Центральная улица, 4", "Троицк, Центральная улица, 4"].map(
    (displayName) => ({ displayName, latitude: 55, longitude: 37 }),
  );
  assert.deepEqual(relevantPlaces(items, "Центральная 4", "Троицк"), [items[2], items[1]]);
  assert.deepEqual(relevantPlaces(items, "Несуществующаяабвгд 199999", "Москва"), []);
});

test("Поиск без выбора города сохраняет адреса из разных регионов", () => {
  const items = ["Казань", "Казань, улица Баумана, 12", "Екатеринбург, улица Баумана, 12"].map(
    (displayName) => ({ displayName, latitude: 56, longitude: 50 }),
  );
  assert.deepEqual(relevantPlaces(items, "Баумана 12"), items.slice(1));
  assert.deepEqual(relevantPlaces(items.slice(0, 2), "Казань, Баумана 12"), [items[1]]);
  assert.deepEqual(relevantPlaces(items.slice(0, 1), "Казань"), [items[0]]);
});
