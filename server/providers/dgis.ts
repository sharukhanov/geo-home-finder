import { guardedFetch } from "./budget";
// 2GIS implementation of the routing and geocoding contracts.
//
// Everything specific to 2GIS — endpoints, request shapes, WKT parsing, the
// rush-hour timestamp format — is contained in this file.
//
// Docs:
//   https://docs.2gis.com/en/api/navigation/isochrone/overview
//   https://docs.2gis.com/en/api/navigation/routing/overview
//   https://docs.2gis.com/en/api/navigation/public-transport/overview
//   https://docs.2gis.com/en/api/search/places/overview

import { nextServiceDay, departureTime } from "@shared/journey";
import { parse as parseWkt } from "wellknown";
import type { Geometry, MultiPolygon, Polygon } from "geojson";
import { ProviderLimitError } from "./types";
import type {
  GeoPoint,
  ProviderCheck,
  GeocodeResult,
  GeocodingProvider,
  IsochroneRequest,
  RoutingProvider,
  Transport,
} from "./types";

const ISOCHRONE_URL = process.env.DGIS_ISOCHRONE_URL ?? "https://routing.api.2gis.com/isochrone/2.0.0";
const ROUTING_URL = "https://routing.api.2gis.com/routing/7.0.0/global";
const PUBLIC_TRANSPORT_URL = "https://routing.api.2gis.com/public_transport/2.0";
const ITEMS_URL = "https://catalog.api.2gis.com/3.0/items";
const GEOCODE_URL = "https://catalog.api.2gis.com/3.0/items/geocode";

// Documented ceiling for a single isochrone duration.
const MAX_ISOCHRONE_SEC = 3600;

const PT_MODES = [
  "metro",
  "light_metro",
  "bus",
  "trolleybus",
  "tram",
  "shuttle_bus",
  "suburban_train",
];

// Restrict searches only for explicitly configured regional deployments.
const BIAS_LON = process.env.GEOCODER_BIAS_LON;
const BIAS_LAT = process.env.GEOCODER_BIAS_LAT;
const BIAS_RADIUS = process.env.GEOCODER_BIAS_RADIUS ?? "40000";

function apiKey(): string | undefined {
  return process.env.DGIS_API_KEY;
}

// --- helpers ------------------------------------------------------------

function toMultiPolygon(geom: Geometry | null): MultiPolygon | null {
  if (!geom) return null;
  if (geom.type === "MultiPolygon") return geom;
  if (geom.type === "Polygon") {
    return { type: "MultiPolygon", coordinates: [(geom as Polygon).coordinates] };
  }
  return null;
}

// RFC 3339 UTC timestamp for the next weekday at the given Moscow hour, so
// 2GIS uses typical rush-hour traffic instead of the current moment.
export function nextWeekdayStartTime(hourMsk: number, durationSec: number, now = new Date()): string {
  return departureTime(nextServiceDay(now), hourMsk, durationSec);
}

// Without a deadline a hung upstream holds the request open indefinitely: the
// user watches a spinner forever and the connections pile up on our side.
const REQUEST_TIMEOUT_MS = 12_000;

// Isochrones are far heavier than a single route: 2GIS walks the whole network
// out to the time limit, and public transport with a rush-hour timestamp is the
// slowest case of all. A 12s deadline was cutting real answers off and dropping
// the service into approximate mode, so this one gets its own, longer budget.
const ISOCHRONE_TIMEOUT_MS = Number(process.env.DGIS_ISOCHRONE_TIMEOUT_MS ?? 25_000);

// The pilot shares a key across all modes. Space bursts without caching polygons.
let nextSlot = 0;
async function waitForSlot() {
  if (process.env.FATERA_LIVE_PILOT !== "1") return;
  const now = Date.now();
  const slot = Math.max(now, nextSlot);
  if (slot-now > 6000) throw new ProviderLimitError();
  nextSlot = slot + 280;
  if (slot > now) await new Promise(resolve => setTimeout(resolve,slot-now));
}

// Return HTTP status to diagnostics without echoing provider response bodies.
async function postJsonDetailed(
  url: string,
  body: unknown,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<{ data: any | null; error: string | null }> {
  const key = apiKey();
  if (!key) return { data: null, error: "DGIS_API_KEY не задан" };

  await waitForSlot();
  let response: Response;
  try {
    const send = () => guardedFetch(url===ISOCHRONE_URL?"isochrone":"routing",()=>fetch(`${url}?key=${encodeURIComponent(key)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs), redirect:"error",
    }));
    response = await send();
    if (response.status === 429 && process.env.FATERA_LIVE_PILOT === "1") {
      const after = Number(response.headers.get("retry-after") || 1);
      if (Number.isFinite(after) && after >= 0 && after <= 3) {
        await response.body?.cancel();
        await new Promise(resolve => setTimeout(resolve, Math.max(after,1)*1000));
        await waitForSlot();
        response = await send();
      }
    }
  } catch (err) {
    if(err instanceof ProviderLimitError) throw err;
    const timedOut = err instanceof Error && err.name === "TimeoutError";
    const message = "Ошибка соединения";
    // Name the deadline in the message: "it timed out" is only actionable if
    // you know what it timed out against.
    console.error(
      timedOut
        ? `2GIS request to ${url} exceeded ${timeoutMs}ms`
        : `2GIS request to ${url} failed: ${message}`,
    );
    return {
      data: null,
      error: timedOut ? `не ответил за ${timeoutMs} мс` : `сеть: ${message}`,
    };
  }

  if (response.status === 204) return {data:null,error:'Нет маршрута'};
  if (!response.ok) {
    await response.body?.cancel();
    console.error(`2GIS HTTP ${response.status} (${url})`);
    return { data: null, error: `HTTP ${response.status}` };
  }
  return { data: await response.json(), error: null };
}

async function postJson(
  url: string,
  body: unknown,
  timeoutMs?: number,
): Promise<any | null> {
  const response = await postJsonDetailed(url, body, timeoutMs);
  if (response.error === "HTTP 429") throw new ProviderLimitError();
  return response.data;
}

interface DgisItem {
  full_name?: string;
  name?: string;
  address_name?: string;
  point?: { lat: number; lon: number };
}

async function getItems(
  baseUrl: string,
  params: Record<string, string>,
): Promise<DgisItem[]> {
  const key = apiKey();
  if (!key) return [];

  const url = new URL(baseUrl);
  url.searchParams.set("key", key);
  url.searchParams.set("fields", "items.point,items.full_name,items.address_name");
  url.searchParams.set("locale", "ru_RU");
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, v);
  }

  const response = await guardedFetch(baseUrl===GEOCODE_URL?"geocoder":"places",()=>fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),redirect:"error" }));
  if(response.status===429) throw new ProviderLimitError();
  if (!response.ok) {
    // 404 simply means "nothing found" for these endpoints.
    if (response.status !== 404) {
      console.error(`2GIS HTTP ${response.status} for ${baseUrl}`);
    }
    return [];
  }

  const data = (await response.json()) as { result?: { items?: DgisItem[] } };
  return data.result?.items ?? [];
}

function itemsToResults(items: DgisItem[]): GeocodeResult[] {
  return items
    .filter((item) => item.point)
    .map((item) => ({
      displayName: [item.full_name || item.name, item.address_name]
        .filter((part,i) => part && (!i || !item.full_name?.includes(part)))
        .join(", "),
      latitude: item.point!.lat,
      longitude: item.point!.lon,
    }))
    .filter((r) => r.displayName);
}

// Keep the WKT short enough for a URL — isochrone rings have many vertices.
function simplifyRing(ring: number[][], max = 30): number[][] {
  if (ring.length <= max) return ring;
  const step = Math.ceil(ring.length / max);
  const out: number[][] = [];
  for (let i = 0; i < ring.length; i += step) out.push(ring[i]);
  return out;
}

// --- provider -----------------------------------------------------------

export const dgisProvider: RoutingProvider & GeocodingProvider = {
  name: "2gis",

  isAvailable() {
    return Boolean(apiKey());
  },

  async isochrone({ lat, lng, durationSec, transport, arrivalHour, serviceDay = nextServiceDay() }: IsochroneRequest) {
    // Older saved points can exceed the standard limit. Never silently shorten a trip.
    if (durationSec > MAX_ISOCHRONE_SEC) return null;
    const data = await postJson(
      ISOCHRONE_URL,
      {
        start: { lat, lon: lng },
        durations: [durationSec],
        transport,
        reverse: true,
        start_time: departureTime(serviceDay,arrivalHour,durationSec),
        detailing: 1,
        ...(transport === "public_transport" && {public_transport_types: PT_MODES}),
      },
      ISOCHRONE_TIMEOUT_MS,
    );
    if (!data) return null;

    const wkt = (data.isochrones as Array<{ geometry?: string }> | undefined)?.[0]?.geometry;
    if (!wkt) {
      console.error("2GIS isochrone response had no geometry");
      return null;
    }
    return toMultiPolygon(parseWkt(wkt));
  },

  async selfTest(point: GeoPoint): Promise<ProviderCheck[]> {
    const checks: ProviderCheck[] = [
      {
        label: "Ключ DGIS_API_KEY задан",
        ok: Boolean(apiKey()),
        detail: apiKey() ? "да" : "нет — без него зоны всегда приблизительные",
      },
    ];
    if (!apiKey()) return checks;

    // One request per transport mode: coverage differs between them, and a
    // city with no public transport data still routes cars fine.
    for (const transport of ["public_transport", "driving", "walking"] as Transport[]) {
      const { data, error } = await postJsonDetailed(
        ISOCHRONE_URL,
        {
          start: { lat: point.lat, lon: point.lng },
          durations: [1800],
          transport,
          reverse: true,
          start_time: nextWeekdayStartTime(9, 1800),
        },
        ISOCHRONE_TIMEOUT_MS,
      );
      const wkt = (data?.isochrones as Array<{ geometry?: string }> | undefined)?.[0]?.geometry;
      checks.push({
        label: `Изохрона 30 мин · ${transport}`,
        ok: Boolean(wkt),
        detail: error ?? (wkt ? "построена" : "ответ без геометрии — для этой точки данных нет"),
      });
    }
    return checks;
  },

  async travelTimeMinutes(from: GeoPoint, to: GeoPoint, transport: Transport, departure: string) {
    const utc = Date.parse(departure) / 1000;
    if (transport === "public_transport") {
      const data = await postJson(PUBLIC_TRANSPORT_URL, {
        source: { point: { lat: from.lat, lon: from.lng } },
        target: { point: { lat: to.lat, lon: to.lng } },
        transport: PT_MODES,
        start_time: utc,
        locale: "ru",
      });
      if (!data) return null;

      const routes: any[] = Array.isArray(data) ? data : (data.result ?? []);
      const durations = routes
        .map((r) => r?.total_duration)
        .filter((d): d is number => typeof d === "number" && Number.isFinite(d) && d >= 0);
      return durations.length > 0 ? Math.ceil(Math.min(...durations) / 60) : null;
    }

    const data = await postJson(ROUTING_URL, {
      points: [
        { type: "stop", lat: from.lat, lon: from.lng },
        { type: "stop", lat: to.lat, lon: to.lng },
      ],
      locale: "ru",
      transport,
      route_mode: "fastest",
      traffic_mode: "statistics",
      utc,
    });
    if (!data) return null;

    const duration = data.result?.[0]?.total_duration;
    return typeof duration === "number" && Number.isFinite(duration) && duration >= 0 ? Math.ceil(duration / 60) : null;
  },

  async search(query: string, limit: number) {
    return itemsToResults(
      await getItems(ITEMS_URL, {
        q: query,
        page_size: String(limit),
        ...(BIAS_LON && BIAS_LAT ? { location: `${BIAS_LON},${BIAS_LAT}`, radius: BIAS_RADIUS } : {}),
        type: "building,street,station,attraction,adm_div.place,adm_div.city,branch",
      }),
    );
  },

  async reverse(lat: number, lng: number) {
    const results = itemsToResults(
      await getItems(GEOCODE_URL, { lat: String(lat), lon: String(lng) }),
    );
    return results[0] ?? null;
  },

  async districtsInPolygon(area: MultiPolygon) {
    const rings = area.coordinates.map((poly) => poly[0]).filter(Boolean);
    if (rings.length === 0) return [];

    // Only one overview lookup per calculation. The UI explicitly marks this as partial.
    const size = (ring:number[][]) => Math.abs(ring.slice(1).reduce((sum,[x,y],i) =>
      sum + x*ring[i][1] - y*ring[i][0], 0));
    const largest = rings.reduce((a,b)=>size(b)>size(a)?b:a);
    const simplified = simplifyRing(largest);
    if (simplified.length < 4) return [];

    const first = simplified[0];
    const last = simplified[simplified.length - 1];
    const closed =
      first[0] === last[0] && first[1] === last[1] ? simplified : [...simplified, first];

    const wkt = `POLYGON((${closed
      .map(([lon, lat]) => `${lon.toFixed(6)} ${lat.toFixed(6)}`)
      .join(",")}))`;

    const items = await getItems(ITEMS_URL, {
      polygon: wkt,
      type: "adm_div.district",
      page_size: "20",
    });
    const names = items.map((i) => i.name || i.full_name || "").filter(Boolean);
    return Array.from(new Set(names));
  },
};
