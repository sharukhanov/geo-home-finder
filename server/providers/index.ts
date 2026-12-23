// Provider selection.
//
// To move off 2GIS (for example when the API key expires), add a module here
// implementing RoutingProvider / GeocodingProvider and register it below —
// nothing outside server/providers/ needs to change.

import type { MultiPolygon } from "geojson";
import { dgisProvider } from "./dgis";
import { nominatimProvider } from "./nominatim";
import type { GeocodingProvider, IsochroneRequest, RoutingProvider } from "./types";

export * from "./types";

// Share identical calls only while the request is in flight. Do not retain
// returned polygons, nor round nearby locations to the same coordinates.
function withConcurrentRequests(provider: RoutingProvider): RoutingProvider {
  const pending = new Map<string, Promise<MultiPolygon | null>>();
  return {
    ...provider,
    isochrone(request: IsochroneRequest) {
      const key = JSON.stringify(request);
      const existing = pending.get(key);
      if (existing) return existing;
      const task = provider.isochrone(request).finally(() => pending.delete(key));
      pending.set(key, task);
      return task;
    },
  };
}

const ROUTING_PROVIDERS: Record<string, RoutingProvider> = {
  "2gis": dgisProvider,
};

// Which engine does routing/isochrones. Only 2GIS today.
const selected = process.env.GEO_PROVIDER ?? "2gis";

export const routingProvider: RoutingProvider = withConcurrentRequests(
  ROUTING_PROVIDERS[selected] ?? dgisProvider,
);

// Geocoders are tried in order until one returns something.
export const geocodingProviders: GeocodingProvider[] = [
  dgisProvider,
  nominatimProvider,
];
