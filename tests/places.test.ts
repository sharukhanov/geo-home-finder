import test from "node:test";
import assert from "node:assert/strict";
import type { MultiPolygon } from "geojson";
import {
  collect,
  groupPlaces,
  countFilters,
  filterOf,
  toggleFilters,
  tilesFor,
  source,
  loadTile,
  placeDetails,
  type Place,
} from "../client/src/pilot/places";

test("В «Где поесть» у каждого заведения один фильтр, магазины и клубы остаются отдельно", () => {
  for (const [subclass, venue] of Object.entries({
    cafe: "cafes",
    coffee_shop: "coffee",
    restaurant: "restaurants",
    fast_food: "quick",
    food_court: "courts",
    bakery: "bakeries",
    pastry: "bakeries",
    ice_cream: "bakeries",
    bar: "bars",
    pub: "bars",
  })) {
    const item = placeDetails({ subclass });
    assert.equal(item?.category, "dining");
    assert.equal(item?.venue, venue);
    assert.ok(item?.venueLabel);
  }
  assert.equal(placeDetails({ class: "bar", subclass: "nightclub" })?.category, "entertainment");
  assert.equal(placeDetails({ class: "shop", subclass: "coffee", name: "Кофе в зёрнах" }), undefined);
  assert.equal(placeDetails({ class: "shop", subclass: "deli", name: "Кофе" })?.category, "food");
});

test("Кофейни с общей меткой кафе или быстрого питания распознаются по кухне и названию", () => {
  for (const tags of [
    { subclass: "cafe", cuisine: "coffee_shop" },
    { subclass: "cafe", name: "Кофейня у парка" },
    { subclass: "fast_food", name: "One Price Coffee" },
    { subclass: "fast_food", name: "Pravda", "name:ru": "Правда Кофе" },
  ]) {
    assert.equal(placeDetails(tags)?.venue, "coffee");
  }
  assert.equal(placeDetails({ class: "restaurant", name: "Кофе и кухня" })?.venue, "restaurants");
  assert.equal(placeDetails({ class: "cafe", name: "Брусника" })?.venue, "cafes");
});

test("Торговый центр попадает в развлечения, супермаркет остаётся в продуктовых", () => {
  assert.deepEqual(placeDetails({ class: "shop", subclass: "mall", name: "Mall", "name:ru": "ТЦ Тест" }), {
    category: "entertainment",
    venue: "malls",
    venueLabel: "Торговый центр",
    displayName: "ТЦ Тест",
  });
  assert.equal(placeDetails({ class: "grocery", subclass: "supermarket" })?.category, "food");
  assert.equal(placeDetails({ class: "shop", subclass: "clothes" }), undefined);
});

test("Фильтры досуга различают типы заведений и исключают дворовые площадки, арт-объекты и обычные парки", () => {
  for (const [subclass, venue] of Object.entries({
    cinema: "cinemas",
    theatre: "theatres",
    museum: "culture",
    gallery: "culture",
    arts_centre: "culture",
    escape_game: "games",
    bowling_alley: "games",
    amusement_arcade: "games",
    billiards: "games",
    theme_park: "family",
    water_park: "family",
    zoo: "family",
    aquarium: "family",
    nightclub: "nightlife",
  })) {
    const item = placeDetails({ subclass });
    assert.equal(item?.category, "entertainment");
    assert.equal(item?.venue, venue);
    assert.ok(item?.displayName);
  }
  assert.equal(placeDetails({ class: "art_gallery", subclass: "artwork" }), undefined);
  assert.equal(placeDetails({ class: "playground" }), undefined);
  assert.equal(placeDetails({ class: "park" })?.category, "parks");
});

const square = (x: number, y: number, d: number) => [
  [x, y],
  [x + d, y],
  [x + d, y + d],
  [x, y + d],
  [x, y],
];
const a = square(37.55, 55.7, 0.02),
  b = square(37.8, 55.8, 0.003);
const area: MultiPolygon = { type: "MultiPolygon", coordinates: [[a, square(37.56, 55.71, 0.005)], [b]] };
function point(id: string, longitude: number, latitude: number): Place {
  return { id, latitude, longitude, displayName: "Детский сад", category: "kids" };
}

test("Учитываются отдельные участки и отверстия, повтор метки с соседнего тайла исключён", () => {
  const p = point("1", 37.551, 55.701),
    q = point("2", 37.801, 55.801);
  const hole = point("3", 37.562, 55.712),
    outside = point("4", 37.7, 55.74);
  assert.deepEqual(
    collect(area, [
      [p, hole, outside],
      [p, q],
    ]),
    [p, q],
  );
});

test("Раздельные участки запрашивают только свои тайлы", () => {
  const ids = (coords: MultiPolygon["coordinates"]) =>
    tilesFor({ type: "MultiPolygon", coordinates: coords }).map((t) => t.x + "/" + t.y);
  assert.deepEqual(ids(area.coordinates).sort(), [...ids([[a]]), ...ids([[b]])].sort());
});

test("Соседние метки по разные стороны сетки объединяются, при увеличении разделяются", () => {
  const p = point("1", 39, 10),
    q = point("2", 41, 10),
    r = point("3", 99, 10);
  const groups = (scale: number) =>
    groupPlaces([p, q, r], (t) => ({ x: t.longitude * scale, y: t.latitude * scale }));
  assert.deepEqual(groups(1), [[p, q], [r]]);
  assert.deepEqual(groups(30), [[p], [q], [r]]);
});

test("Парки, кофейни и магазины включаются независимо и считаются в одной группе", () => {
  const filters = toggleFilters(toggleFilters(["parks"], ["coffee"]), ["food"]);
  const items = ["park", "supermarket", "cafe", "coffee_shop", "coffee_shop"].map((subclass, i) => ({
    ...point(String(i), 37.551, 55.701),
    ...placeDetails({ subclass })!,
  }));
  const active = items.filter((p) => filters.includes(filterOf(p)));
  const cells = groupPlaces(active, () => ({ x: 10, y: 15 }));
  assert.equal(cells.length, 1);
  assert.equal(cells[0].length, 4);
  assert.deepEqual(Object.fromEntries(countFilters(cells[0])), { parks: 1, coffee: 2, food: 1 });
  assert.deepEqual(toggleFilters(filters, ["coffee"]), ["parks", "food"]);
  assert.deepEqual(toggleFilters(filters, filters), []);
});

test("Выбор всех заведений сохраняет другие категории и исключает повтор кофеен", () => {
  const selection = toggleFilters(["parks", "coffee", "food", "malls"], ["cafes", "coffee", "restaurants"]);
  assert.deepEqual(selection, ["parks", "coffee", "food", "malls", "cafes", "restaurants"]);
  assert.deepEqual(toggleFilters(selection, ["cafes", "coffee", "restaurants"]), ["parks", "food", "malls"]);
});

test("Инфраструктура обращается только к OpenFreeMap и повторно использует тайл", async (t) => {
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    urls.push(url);
    return url.endsWith("/planet")
      ? Response.json({ tiles: ["https://tiles.openfreemap.org/planet/test/{z}/{x}/{y}.pbf"] })
      : new Response(new Uint8Array());
  });
  const signal = new AbortController().signal;
  for (let i = 0; i < 2; i++) await loadTile(await source(signal), { x: 1, y: 2 }, signal);
  assert.deepEqual(urls, [
    "https://tiles.openfreemap.org/planet",
    "https://tiles.openfreemap.org/planet/test/14/1/2.pbf",
  ]);
  await source(signal, true);
  assert.equal(urls.length, 3);
  assert.equal(urls.at(-1), "https://tiles.openfreemap.org/planet");
});
