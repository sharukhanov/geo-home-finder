import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import type { MultiPolygon } from "geojson";
import { inZone } from "./model";

export type Category =
  | "parks"
  | "food"
  | "school"
  | "kids"
  | "sports"
  | "health"
  | "pharmacy"
  | "transport"
  | "dining"
  | "entertainment";
type Leisure = "malls" | "cinemas" | "theatres" | "culture" | "games" | "family" | "nightlife";
type Dining = "cafes" | "coffee" | "restaurants" | "quick" | "courts" | "bakeries" | "bars";
export type Venue = Leisure | Dining;
export type PlaceFilter = Category | Venue;
export type Place = {
  id: string;
  category: Category;
  venue?: Venue;
  venueLabel?: string;
  displayName: string;
  latitude: number;
  longitude: number;
};

// Keep only individual filters in the selection. "All" is a bulk action, never a second layer.
export function toggleFilters(current: PlaceFilter[], targets: PlaceFilter[]) {
  const next = new Set(current);
  const remove = targets.every((id) => next.has(id));
  for (const id of targets) {
    if (remove) next.delete(id);
    else next.add(id);
  }
  return Array.from(next);
}

export function filterOf(place: Place) {
  return place.venue ?? place.category;
}

export function countFilters(places: Place[]) {
  const counts = new Map<PlaceFilter, number>();
  for (const place of places) {
    const id = filterOf(place);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}
type Kind =
  | [Exclude<Category, "entertainment" | "dining">, string]
  | ["entertainment", string, Leisure]
  | ["dining", string, Dining];
const kinds: Record<string, Kind> = {
  cafe: ["dining", "Кафе", "cafes"],
  coffee_shop: ["dining", "Кофейня", "coffee"],
  restaurant: ["dining", "Ресторан", "restaurants"],
  fast_food: ["dining", "Фастфуд", "quick"],
  food_court: ["dining", "Фуд-корт", "courts"],
  bakery: ["dining", "Пекарня", "bakeries"],
  pastry: ["dining", "Кондитерская", "bakeries"],
  ice_cream: ["dining", "Мороженое", "bakeries"],
  bar: ["dining", "Бар", "bars"],
  pub: ["dining", "Паб", "bars"],
  mall: ["entertainment", "Торговый центр", "malls"],
  cinema: ["entertainment", "Кинотеатр", "cinemas"],
  theatre: ["entertainment", "Театр", "theatres"],
  museum: ["entertainment", "Музей", "culture"],
  gallery: ["entertainment", "Галерея", "culture"],
  arts_centre: ["entertainment", "Культурный центр", "culture"],
  escape_game: ["entertainment", "Квест", "games"],
  bowling_alley: ["entertainment", "Боулинг", "games"],
  billiards: ["entertainment", "Бильярд", "games"],
  amusement_arcade: ["entertainment", "Игровой центр", "games"],
  theme_park: ["entertainment", "Парк развлечений", "family"],
  water_park: ["entertainment", "Аквапарк", "family"],
  zoo: ["entertainment", "Зоопарк", "family"],
  aquarium: ["entertainment", "Океанариум", "family"],
  nightclub: ["entertainment", "Ночной клуб", "nightlife"],
  park: ["parks", "Парк"],
  supermarket: ["food", "Супермаркет"],
  convenience: ["food", "Продуктовый магазин"],
  greengrocer: ["food", "Овощной магазин"],
  deli: ["food", "Гастроном"],
  school: ["school", "Школа"],
  kindergarten: ["kids", "Детский сад"],
  sports_centre: ["sports", "Спортивный центр"],
  fitness_centre: ["sports", "Фитнес-клуб"],
  gym: ["sports", "Спортзал"],
  clinic: ["health", "Клиника"],
  hospital: ["health", "Больница"],
  doctors: ["health", "Врачебный кабинет"],
  pharmacy: ["pharmacy", "Аптека"],
  bus_stop: ["transport", "Остановка"],
  tram_stop: ["transport", "Трамвайная остановка"],
  subway_entrance: ["transport", "Вход в метро"],
  station: ["transport", "Станция"],
  halt: ["transport", "Остановка поездов"],
};

const z = 14,
  size = 2 ** z;
type Tile = { x: number; y: number };
const tileX = (lon: number) => Math.floor(((lon + 180) / 360) * size);
const tileY = (lat: number) =>
  Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) * size) / 2);

// Only visit rows crossed by each exterior. A narrow or disconnected zone
// should not trigger a scan of all the tiles between its extremities.
export function tilesFor(area: MultiPolygon) {
  const tiles = new Map<string, Tile>();
  for (const [ring] of area.coordinates) {
    const rows = new Map<number, [number, number]>();
    for (let i = 1; i < ring.length; i++) {
      const [lon, lat] = ring[i],
        [prevLon, prevLat] = ring[i - 1];
      const x = tileX(lon),
        y = tileY(lat),
        px = tileX(prevLon),
        py = tileY(prevLat);
      if (Math.abs(x - px) > 512 || Math.abs(y - py) > 512) throw Error("extent");
      for (let j = Math.min(y, py); j <= Math.max(y, py); j++) {
        const [a, b] = rows.get(j) ?? [x, x];
        rows.set(j, [Math.min(a, x, px), Math.max(b, x, px)]);
      }
    }
    for (const [y, [lo, hi]] of Array.from(rows))
      for (let x = lo; x <= hi; x++) {
        if (tiles.size >= 10000) throw Error("extent");
        tiles.set(x + "/" + y, { x, y });
      }
  }
  const list = Array.from(tiles.values());
  const cx = list.reduce((s, t) => s + t.x, 0) / list.length,
    cy = list.reduce((s, t) => s + t.y, 0) / list.length;
  const distance = (t: Tile) => (t.x - cx) ** 2 + (t.y - cy) ** 2;
  return list.sort((a, b) => distance(a) - distance(b));
}

// Tiles often tag coffee shops as cafes or takeaway counters. Never reclassify retail shops by name.
const coffeeName = /кофе|coffee|кофикс|старбакс|starbucks/i;

export function placeDetails(p: Record<string, string | number | boolean>) {
  // Use the specific tag: a gallery and a street sculpture can share the same class.
  const kind = String(p.subclass || p.class);
  if (!Object.hasOwn(kinds, kind)) return;
  const coffee =
    (kind === "cafe" || kind === "fast_food") &&
    (p.cuisine === "coffee_shop" || coffeeName.test(String(p["name:ru"] || p.name || "")));
  const [category, fallback, venue] = kinds[coffee ? "coffee_shop" : kind];
  const displayName = String(p["name:ru"] || p.name || fallback);
  return { category, displayName, ...(venue && { venue, venueLabel: fallback }) };
}

export function readPlaces(buffer: ArrayBuffer, { x, y }: Tile) {
  const layer = new VectorTile(new PbfReader(buffer)).layers.poi;
  const result: Place[] = [];
  if (!layer) return result;
  for (let i = 0; i < layer.length; i++) {
    const f = layer.feature(i),
      p = f.properties;
    if (f.type !== 1) continue;
    const details = placeDetails(p);
    if (!details) continue;
    const g = f.toGeoJSON(x, y, z).geometry;
    if (g.type !== "Point") continue;
    const [longitude, latitude] = g.coordinates;
    result.push({
      ...details,
      longitude,
      latitude,
      id: String(f.id ?? [longitude, latitude, p.subclass || p.class, details.displayName].join("/")),
    });
  }
  return result;
}

export function collect(area: MultiPolygon, batches: Place[][]) {
  const distinct = new Map<string, Place>();
  for (const places of batches)
    for (const p of places) {
      if (!distinct.has(p.id) && inZone(area, p)) distinct.set(p.id, p);
    }
  return Array.from(distinct.values());
}

// Cache only decoded public POIs, never individual search zones.
const cache = new Map<string, Place[]>();
let template = "",
  expires = 0;
export async function source(signal: AbortSignal) {
  if (Date.now() < expires) return template;
  const res = await fetch("https://tiles.openfreemap.org/planet", {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  });
  if (!res.ok) throw Error("source");
  const url = (await res.json()).tiles?.[0];
  if (typeof url !== "string" || !url.startsWith("https://tiles.openfreemap.org/planet/"))
    throw Error("tiles");
  template = url;
  expires = Date.now() + 3600000;
  return template;
}

export async function loadTile(base: string, tile: Tile, signal: AbortSignal) {
  const url = base.replace("{z}", String(z)).replace("{x}", String(tile.x)).replace("{y}", String(tile.y));
  const hit = cache.get(url);
  if (hit) return hit;
  const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]) });
  if (!response.ok) throw Error("tile");
  const places = readPlaces(await response.arrayBuffer(), tile);
  cache.set(url, places);
  if (cache.size > 240) cache.delete(cache.keys().next().value!);
  return places;
}

// Look in adjacent cells too. Two markers either side of a grid line can
// otherwise overlap even when they are just one pixel apart.
export function groupPlaces(places: Place[], project: (p: Place) => { x: number; y: number }) {
  const gap = 40;
  const buckets = new Map<string, { x: number; y: number; items: Place[] }[]>();
  const groups: Place[][] = [];
  for (const point of places) {
    const { x, y } = project(point),
      col = Math.floor(x / gap),
      row = Math.floor(y / gap);
    let nearest: Place[] | undefined,
      best = gap;
    for (let i = col - 1; i <= col + 1; i++)
      for (let j = row - 1; j <= row + 1; j++) {
        for (const anchor of buckets.get(i + ":" + j) ?? []) {
          const distance = Math.hypot(anchor.x - x, anchor.y - y);
          if (distance < best) {
            nearest = anchor.items;
            best = distance;
          }
        }
      }
    if (nearest) nearest.push(point);
    else {
      const items = [point],
        key = col + ":" + row;
      groups.push(items);
      buckets.set(key, [...(buckets.get(key) ?? []), { x, y, items }]);
    }
  }
  return groups;
}
