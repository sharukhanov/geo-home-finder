import type { AttractionPoint } from "@shared/schema";
import type { MultiPolygon } from "geojson";
import clipping, { type Ring } from "polygon-clipping";
import { calculateDistance, type GeocodeResult } from "../lib/map-utils";
import type { CalculateResponse } from "../lib/geo-types";

export type Point = Omit<AttractionPoint, "userId" | "createdAt">;
export type Area = Extract<CalculateResponse, { mode: "isochrone" }>;
export type Journey = { pointId: number; minutes: number | null; departure?: string; limited?: boolean };
export const zoneTitle = "Оптимальная зона проживания";

export const examples: Point[] = [
  {
    id: -1,
    type: "work",
    name: "Работа",
    address: "Москва-Сити",
    latitude: 55.7483,
    longitude: 37.5405,
    transport: "driving",
    travelTimeMinutes: 30,
    arrivalHour: 9,
  },
  {
    id: -2,
    type: "study",
    name: "Учёба",
    address: "МГУ",
    latitude: 55.7033,
    longitude: 37.5302,
    transport: "public_transport",
    travelTimeMinutes: 45,
    arrivalHour: 10,
  },
  {
    id: -3,
    type: "fitness",
    name: "Спортзал",
    address: "Парк Горького",
    latitude: 55.7297,
    longitude: 37.6014,
    transport: "public_transport",
    travelTimeMinutes: 30,
    arrivalHour: 19,
  },
];

const landmarks: [string, number, number][] = [
  ...examples.map((p): [string, number, number] => [p.address, p.latitude, p.longitude]),
  ["Красная площадь", 55.7539, 37.6208],
  ["ВДНХ", 55.8298, 37.6339],
  ["Лужники", 55.7157, 37.5537],
  ["Киевский вокзал", 55.7435, 37.5662],
  ["Парк Победы", 55.7364, 37.5151],
  ["Сокольники", 55.7947, 37.6797],
  ["Тверская улица", 55.7626, 37.6091],
  ["Арбат", 55.7497, 37.5917],
  ["Коммунарка", 55.5694, 37.4895],
  ["Троицк", 55.4852, 37.3055],
  ["Тёплый Стан", 55.619, 37.508],
  ["Кремль", 55.752, 37.617],
  ["Павелецкий вокзал", 55.7297, 37.64],
  ["Славянский бульвар", 55.7296, 37.4706],
  ["Воробьёвы горы", 55.71, 37.542],
  ["Хамовники", 55.731, 37.5803],
];
const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[ ,–-]/g, "");

export function suggestions(text: string): GeocodeResult[] {
  const match = text.trim().match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (match && Math.abs(+match[1]) <= 90 && Math.abs(+match[2]) <= 180)
    return [{ displayName: text.trim(), latitude: +match[1], longitude: +match[2] }];
  const q = normalize(text);
  return landmarks
    .filter(([name]) => normalize(name).includes(q))
    .slice(0, 4)
    .map(([displayName, latitude, longitude]) => ({ displayName, latitude, longitude }));
}

// Deliberately simple, explicitly labelled preview. Never substituted for a failed route.
const metresPerMinute = (p: Point) =>
  p.transport === "walking" ? 75 : p.transport === "driving" ? 350 : 240;

export const radiusMeters = (p: Point) => p.travelTimeMinutes * metresPerMinute(p);

// One colour per supported point. The mint fill is reserved for the intersection.
const pointColors = [
  "#93baff", "#ffbf78", "#d4adff", "#ff94ab", "#bee67b",
  "#56deff", "#ffe367", "#ff805b", "#9d94ff", "#fa83e6",
  "#75e0cc", "#eda975", "#c5e0ff", "#ff647e", "#d6d978",
  "#60a1f7", "#ffc9da", "#de91ff", "#91ce61", "#f7e5bf",
];
export function pointColor(index: number) {
  return pointColors[index % pointColors.length];
}

// Only the straight-line model uses circles. Never infer containment for road isochrones.
export function containedPoint(points: Point[]) {
  if (points.length < 2) return undefined;
  const smallest = points.reduce((a, b) => (radiusMeters(a) < radiusMeters(b) ? a : b));
  const center = (p: Point) => ({ lat: p.latitude, lng: p.longitude });
  return points.every(
    (p) => calculateDistance(center(smallest), center(p)) + radiusMeters(smallest) <= radiusMeters(p),
  )
    ? smallest
    : undefined;
}

export function distanceLabel(point: Point) {
  const r = radiusMeters(point);
  return r < 1000 ? r + " м" : (r / 1000).toLocaleString("ru-RU") + " км";
}
export function previewMinutes(p: Point, from: GeocodeResult) {
  return Math.ceil(
    calculateDistance({ lat: p.latitude, lng: p.longitude }, { lat: from.latitude, lng: from.longitude }) /
      metresPerMinute(p),
  );
}

export function previewArea(points: Point[]): Area {
  const rings = points.map((p) => {
    const radius = radiusMeters(p) / 111195;
    const ring: Ring = Array.from({ length: 128 }, (_, i) => {
      const t = (i * Math.PI) / 64;
      return [
        p.longitude + (Math.cos(t) * radius) / Math.cos((p.latitude * Math.PI) / 180),
        p.latitude + Math.sin(t) * radius,
      ];
    });
    ring.push(ring[0]);
    return [ring];
  });
  const poly = (coordinates: MultiPolygon["coordinates"]): MultiPolygon => ({
    type: "MultiPolygon",
    coordinates,
  });
  const intersection = rings.length ? clipping.intersection(rings[0], ...rings.slice(1)) : [];
  return {
    mode: "isochrone",
    districts: [],
    optimalArea: intersection.length ? poly(intersection) : null,
    isochrones: points.map((p, i) => ({ pointId: p.id, name: p.name, geometry: poly([rings[i]]) })),
  };
}

export function inZone(shape: MultiPolygon | null | undefined, point: GeocodeResult) {
  const { latitude: y, longitude: x } = point;
  return !!shape?.coordinates.some((poly) => {
    let inside = false;
    for (const ring of poly) {
      for (let i = 1; i < ring.length; i++) {
        const [ax, ay] = ring[i - 1],
          [bx, by] = ring[i];
        if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
      }
    }
    return inside;
  });
}

export function sameDestination(a: Point, b: Point) {
  return (
    a.id !== b.id &&
    a.name.trim().toLowerCase() === b.name.trim().toLowerCase() &&
    a.transport === b.transport &&
    a.travelTimeMinutes === b.travelTimeMinutes &&
    a.arrivalHour === b.arrivalHour &&
    Math.abs(a.latitude - b.latitude) < 0.00001 &&
    Math.abs(a.longitude - b.longitude) < 0.00001
  );
}

export function relevantPlaces(items: GeocodeResult[], text: string, city = "") {
  const terms: string[] =
    text
      .toLowerCase()
      .replace(/ё/g, "е")
      .match(/[а-яa-z0-9]+/g) || [];
  const words = terms.filter((t) => t.length >= 3 && !["улица", "проспект", "дом"].includes(t));
  const byCity = (p: GeocodeResult) => Number(normalize(p.displayName).includes(normalize(city)));
  return items
    .filter((p) => {
      const label = normalize(p.displayName);
      if (terms.length > 1 && terms.includes(label) && terms.some((term) => /\d/.test(term))) return false;
      return !words.length || words.some((t) => label.includes(t.slice(0, Math.max(3, t.length - 1))));
    })
    .sort((a, b) => byCity(b) - byCity(a));
}

export function routeVerdict(points: Point[], results: Journey[] | undefined, inside?: boolean) {
  const rows = points.map((p) => ({ p, n: results?.find((r) => r.pointId === p.id)?.minutes ?? null }));
  const known = rows.filter((r) => r.n !== null).length;
  const good = rows.filter(({ n, p }) => n !== null && n <= p.travelTimeMinutes).length;
  const exceeded = known > good;
  const verdict = exceeded ? "over" : known === points.length && known > 0 ? "ok" : "unknown";
  const mismatch = (inside === true && exceeded) || (inside === false && verdict === "ok");
  return { rows, known, good, verdict, mismatch };
}
