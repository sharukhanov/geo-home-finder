import { test } from "node:test";
import assert from "node:assert/strict";
import {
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
