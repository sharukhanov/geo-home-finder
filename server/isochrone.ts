// Optimal-living-area logic.
//
// For each place we ask the routing provider "where can you get within N
// minutes" (an isochrone). The best place to live is the intersection of every
// place's isochrone — the area from which all of them are reachable in time.
//
// The provider behind the isochrones is chosen in server/providers/, so this
// file holds only the product logic.

import polygonClipping from "polygon-clipping";
import type { MultiPolygon } from "geojson";
import { routingProvider, type Transport } from "./providers";
import { nextServiceDay } from "@shared/journey";

export type { Transport };

export interface Isochrone {
  pointId: number;
  name: string;
  geometry: MultiPolygon;
}

export interface OptimalAreaResult {
  isochrones: Isochrone[];
  /** Intersection of all isochrones. Null when they don't overlap at all. */
  optimalArea: MultiPolygon | null;
}

/** Which places the provider couldn't answer for, and how they travel. */
export interface IsochroneFailure {
  pointId: number;
  name: string;
  transport: Transport;
}

export type OptimalAreaOutcome =
  | ({ ok: true } & OptimalAreaResult)
  // Naming what failed is the difference between "the service is broken" and
  // "this city has no bus data — try by car", which the user can act on.
  | { ok: false; failures: IsochroneFailure[] };

// Falls back when any place's isochrone is missing: an intersection computed
// from a subset would quietly answer a different question.
export async function computeOptimalArea(
  points: Array<{
    id: number;
    name: string;
    latitude: number;
    longitude: number;
    travelTimeMinutes: number;
    arrivalHour: number;
    transport: string;
  }>,
  serviceDay = nextServiceDay(),
): Promise<OptimalAreaOutcome> {
  if (!routingProvider.isAvailable()) {
    return {
      ok: false,
      failures: points.map((p) => ({
        pointId: p.id,
        name: p.name,
        transport: (p.transport as Transport) || "public_transport",
      })),
    };
  }

  // In parallel, not one after another: the places are independent, and
  // sequentially the wait — and the timeout budget — multiplied by their
  // number, which is exactly when a slow provider tipped the whole
  // calculation into approximate mode.
  const results = await Promise.all(
    points.map(async (point) => {
      // Each place has its own way of getting there (drive to work, walk to gym).
      const geometry = await routingProvider.isochrone({
        lat: point.latitude,
        lng: point.longitude,
        durationSec: point.travelTimeMinutes * 60,
        transport: (point.transport as Transport) || "public_transport",
        arrivalHour: point.arrivalHour,
        serviceDay,
      });
      const transport = (point.transport as Transport) || "public_transport";
      return geometry
        ? { ok: true as const, value: { pointId: point.id, name: point.name, geometry } }
        : { ok: false as const, failure: { pointId: point.id, name: point.name, transport } };
    }),
  );

  // One missing area makes the intersection meaningless, so the whole
  // calculation falls back rather than quietly answering about fewer places.
  const failures = results.filter((r) => !r.ok).map((r) => r.failure!);
  if (failures.length > 0) return { ok: false, failures };
  const isochrones = results.map((r) => r.value!);

  let optimalArea: MultiPolygon | null;
  if (isochrones.length === 1) {
    optimalArea = isochrones[0].geometry;
  } else {
    // polygon-clipping's coordinate types are stricter tuples than GeoJSON's
    // Position[]; the shapes are identical at runtime, so cast across.
    const geoms = isochrones.map(
      (i) => i.geometry.coordinates as unknown as Parameters<typeof polygonClipping.intersection>[0],
    );
    const intersection = polygonClipping.intersection(geoms[0], ...geoms.slice(1));
    optimalArea =
      intersection.length > 0
        ? {
            type: "MultiPolygon",
            coordinates: intersection as unknown as MultiPolygon["coordinates"],
          }
        : null;
  }

  return { ok: true, isochrones, optimalArea };
}
