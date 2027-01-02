import { mapUrl, fetchMap } from "./mapResource";
import L from "leaflet";
import type { FeatureCollection, MultiPolygon } from "geojson";
import { pointColor, type Area, type Point } from "./model";
import type { Map as GLMap, GeoJSONSource, StyleSpecification } from "maplibre-gl";

// OpenFreeMap Dark keeps city streets, boundaries and place names on separate layers.
export function nightStyle(style: StyleSpecification) {
  const fills: Record<string, string> = {
    water: "#18547b",
    landcover_wood: "#16443f",
    landuse_park: "#1a4943",
    building: "#324657",
    landuse_residential: "#1c2b39",
    "aeroway-area": "#263a4b",
  };
  const source = "openmaptiles";
  const water = style.layers.findIndex((l) => l.id === "water");
  if (water < 0 || !style.sources[source]) throw Error("Unsupported basemap");
  style.layers.splice(water, 0, {
    id: "green-space",
    source,
    type: "fill",
    "source-layer": "landcover",
    filter: ["in", ["get", "class"], ["literal", ["grass", "wood", "scrub"]]],
    paint: { "fill-color": "#18413e" },
  });
  // Only the user's chosen categories should add pictograms to the base map.
  style.layers = style.layers.filter((layer) => layer.type !== "symbol" || !!layer.layout?.["text-field"]);
  for (const layer of style.layers) {
    if (layer.type === "symbol" && layer.layout) delete layer.layout["icon-image"];
    const id = layer.id;
    if (layer.type === "background") layer.paint = { "background-color": "#162431" };
    if (layer.type === "fill" && fills[id])
      layer.paint = { "fill-color": fills[id], "fill-opacity": id === "building" ? 0.8 : 1 };
    if (layer.type === "line") {
      const color = id.startsWith("water")
        ? "#225474"
        : id.includes("casing")
          ? "#111f2d"
          : id.includes("motorway")
            ? "#637488"
            : id.includes("major")
              ? "#526479"
              : id.startsWith("railway")
                ? "#394d61"
                : id.includes("path")
                  ? "#344d52"
                  : "#354759";
      layer.paint = { ...layer.paint, "line-color": color };
    }
    if (layer.type !== "symbol" || !layer.layout?.["text-field"]) continue;
    const road = id.startsWith("highway_name"),
      district = id === "place_suburb",
      city = id.startsWith("place_city");
    if (district) layer.maxzoom = 16;
    layer.layout = {
      ...layer.layout,
      "text-field": ["coalesce", ["get", "name:ru"], ["get", "name"], ["get", "name:latin"], ""],
      "text-transform": "none",
      "text-font": [district || city ? "Noto Sans Bold" : "Noto Sans Regular"],
      "text-letter-spacing": 0.012,
      "text-size": road
        ? ["interpolate", ["linear"], ["zoom"], 10, 12, 14, 15, 17, 17]
        : district
          ? 16
          : city
            ? 19
            : 13,
      ...(road ? { "symbol-spacing": 285 } : {}),
    };
    layer.paint = {
      ...layer.paint,
      "text-color": road ? "#dce9f4" : id === "water_name" ? "#9dd2f1" : "#f5faff",
      "text-halo-color": "#101f2c",
      "text-halo-width": road ? 1.7 : 2,
      "text-halo-blur": 0.5,
    };
  }
  style.layers.push({
    id: "house-numbers",
    type: "symbol",
    source,
    "source-layer": "housenumber",
    minzoom: 15,
    layout: {
      "text-field": ["to-string", ["get", "housenumber"]],
      "text-font": ["Noto Sans Regular"],
      "text-size": ["interpolate", ["linear"], ["zoom"], 15, 12, 18, 15],
      "text-padding": 4,
    },
    paint: { "text-color": "#d3dfea", "text-halo-color": "#182838", "text-halo-width": 1.2 },
  });
  // Some road layers follow the first labels. Keep roads below zones and all labels above.
  style.layers.sort((a, b) => Number(a.type === "symbol") - Number(b.type === "symbol"));
  const sourceId = "fatera-zones";
  style.sources[sourceId] = {
    type: "geojson",
    tolerance: 0,
    data: { type: "FeatureCollection", features: [] },
  };
  style.layers.splice(
    style.layers.findIndex((l) => l.type === "symbol"),
    0,
    {
      id: "zone-fill",
      type: "fill",
      source: sourceId,
      paint: { "fill-color": ["get", "color"], "fill-opacity": ["get", "opacity"] },
    },
    {
      id: "zone-halo",
      type: "line",
      source: sourceId,
      filter: ["==", ["get", "optimal"], true],
      paint: { "line-color": "#051e26", "line-opacity": 0.88, "line-width": 5.5 },
    },
    {
      id: "zone-edge",
      type: "line",
      source: sourceId,
      filter: ["==", ["get", "dashed"], false],
      paint: { "line-color": "#54ffd0", "line-width": 3 },
    },
    {
      id: "zone-dashes",
      type: "line",
      source: sourceId,
      filter: ["==", ["get", "dashed"], true],
      paint: { "line-color": ["get", "color"], "line-width": 2, "line-dasharray": [3, 2.5] },
    },
  );
  return style;
}

export function drawZones(
  view: GLMap,
  area: Area | undefined,
  points: Point[],
  showContours: boolean,
  preview: boolean,
) {
  const data: FeatureCollection<MultiPolygon> = { type: "FeatureCollection", features: [] };
  if (area?.optimalArea)
    data.features.push({
      type: "Feature",
      geometry: area.optimalArea,
      properties: { color: "#16e7a5", opacity: 0.235, optimal: true, dashed: preview && !showContours },
    });
  if (area && showContours)
    for (const { pointId, geometry } of area.isochrones) {
      const index = points.findIndex((p) => p.id === pointId);
      if (index >= 0)
        data.features.push({
          type: "Feature",
          geometry,
          properties: {
            color: pointColor(index),
            opacity: area.optimalArea ? 0.015 : 0.1,
            optimal: false,
            dashed: true,
          },
        });
    }
  view.getSource<GeoJSONSource>("fatera-zones")?.setData(data);
}

export function addVector(map: L.Map, tiles: L.TileLayer, ready: (shown: GLMap | undefined) => void) {
  const abort = new AbortController();
  let layer: L.MaplibreGL | undefined;
  let active = true;
  const stop = () => {
    active = false;
    abort.abort();
    clearTimeout(deadline);
    if (layer && map.hasLayer(layer) && layer.getMaplibreMap()) layer.remove();
  };
  function fallback() {
    if (!active) return;
    stop();
    if (!map.hasLayer(tiles)) tiles.addTo(map);
    ready(undefined);
  }
  const deadline = setTimeout(fallback, 25000);
  async function start() {
    if (!window.WebGL2RenderingContext || import.meta.env.VITE_MAP_TILE_URL) return fallback();
    const probe = document.createElement("canvas").getContext("webgl2");
    if (!probe) return fallback();
    probe.getExtension("WEBGL_lose_context")?.loseContext();
    const style = nightStyle(await fetchMap(
      "https://tiles.openfreemap.org/styles/dark", abort.signal, (r) => r.json(),
    ));
    const [gl, { default: workerUrl }] = await Promise.all([
      import("maplibre-gl"),
      import("maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url"),
      import("@maplibre/maplibre-gl-leaflet"),
    ]);
    if (!active) return;
    gl.setWorkerUrl(workerUrl);
    layer = L.maplibreGL({
      style,
      interactive: false,
      pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
      transformRequest: (url) => ({ url: mapUrl(url) }),
      attributionControl: {
        customAttribution:
          '© <a href="https://openmaptiles.org/">OpenMapTiles</a> © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      },
    });
    layer.addTo(map);
    const container = layer.getContainer();
    container.style.visibility = "hidden";
    const view = layer.getMaplibreMap();
    view.on("webglcontextlost", fallback);
    // A single missing glyph or tile must not tear down a working basemap.
    // Wait for a labelled frame, including after a pan or a slow first render.
    const show = () => {
      if (!active || !view.getSource("openmaptiles") || !view.isSourceLoaded("openmaptiles") ||
          !view.queryRenderedFeatures().some((f) => f.layer.type === "symbol")) return;
      view.off("idle", show);
      clearTimeout(deadline);
      container.style.visibility = "visible";
      tiles.remove();
      ready(view);
    };
    view.on("idle", show);
  }
  start().catch(fallback);
  return stop;
}
