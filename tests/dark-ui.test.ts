import { test } from "node:test";
import assert from "node:assert/strict";
import { examples, previewArea, previewMinutes, suggestions } from "../client/src/pilot/model";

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
