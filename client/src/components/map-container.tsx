import { useEffect, useRef } from "react";
import L from "leaflet";
// Leaflet finds its default marker images by guessing a path from the URL its
// stylesheet was loaded from. That guess only works for a CDN copy; now that
// the stylesheet is bundled, the images have to be wired up explicitly or the
// markers render as broken images.
import markerIconUrl from "leaflet/dist/images/marker-icon.png";
import markerIconRetinaUrl from "leaflet/dist/images/marker-icon-2x.png";
import markerShadowUrl from "leaflet/dist/images/marker-shadow.png";
import type {
  ExpressionSpecification,
  Map as MapLibreMap,
  StyleSpecification,
} from "maplibre-gl";
import type { MultiPolygon } from "geojson";
import type { AttractionPoint, Zone } from "@shared/schema";
import type { IsochroneFeature } from "@/lib/geo-types";
import { cn } from "@/lib/utils";

// OpenStreetMap. Not the prettiest option tried, but the only free one whose
// Russian data is current: it is surveyed by people who live here, while the
// commercial basemaps carry a years-old picture of Moscow. A good-looking map
// that shows the wrong city is no use for choosing where to live.
//
// CSS in index.css mutes these tiles so the coloured zones read on top.
const RASTER_TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const RASTER_ATTRIBUTION =
  '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>';

// Opt-in, by setting VITE_MAP_VECTOR_STYLE to a style URL. OpenFreeMap's
// "liberty" is sharper and carries Russian-only labels, but its server is not
// reachable from much of Russia. Kept wired up for when the tiles can be
// relayed through our own server, which would make it reachable for everyone.
const VECTOR_STYLE_URL = import.meta.env.VITE_MAP_VECTOR_STYLE;

/**
 * Puts the Russian name first on every label that has one.
 *
 * The style ships bilingual labels with the latin form first, which reads as a
 * foreign map to the people this is for: "Balashikha / Балашиха". Each label
 * layer is rewritten to prefer `name:ru`, falling back to whatever the feature
 * does have, so places without a Russian name still get a label rather than a
 * blank.
 */
function preferRussianLabels(map: MapLibreMap): void {
  const russianFirst: ExpressionSpecification = [
    "coalesce",
    ["get", "name:ru"],
    ["get", "name"],
    "",
  ];
  for (const layer of map.getStyle().layers ?? []) {
    if (layer.type !== "symbol") continue;
    // Not every symbol layer carries text — icon-only layers have no field,
    // and setting one on them would print labels the style never intended.
    if (!map.getLayoutProperty(layer.id, "text-field")) continue;
    map.setLayoutProperty(layer.id, "text-field", russianFirst);
  }
}

/** How long to wait for the vector host before giving up on it. */
const VECTOR_TIMEOUT_MS = 6000;

/**
 * Fetches the vector style and loads the engine that draws it, or resolves
 * null if that cannot be done — in which case the raster basemap simply stays.
 *
 * The style is fetched first, and the already-parsed object is handed to
 * MapLibre rather than the URL. That way one request decides the question: if
 * the host is unreachable this returns null in a moment and nobody downloads a
 * megabyte of renderer for a map that will never draw.
 *
 * MapLibre decodes tiles in a web worker, which it starts from a URL it works
 * out at runtime. That guess does not survive bundling — the built app logged
 * "Worker failed to load" and drew nothing — so the worker is imported as an
 * asset of its own and handed over explicitly.
 */
async function upgradeToVectorBasemap(): Promise<StyleSpecification | null> {
  if (!VECTOR_STYLE_URL) return null;

  let style: StyleSpecification;
  try {
    const res = await fetch(VECTOR_STYLE_URL, {
      signal: AbortSignal.timeout(VECTOR_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    style = (await res.json()) as StyleSpecification;
  } catch {
    // Blocked, offline, or too slow to be worth waiting for.
    return null;
  }

  try {
    const [maplibregl, { default: workerUrl }] = await Promise.all([
      import("maplibre-gl"),
      import("maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url"),
      import("@maplibre/maplibre-gl-leaflet"),
    ]);
    maplibregl.setWorkerUrl(workerUrl);
    return style;
  } catch {
    return null;
  }
}

L.Icon.Default.mergeOptions({
  iconUrl: markerIconUrl,
  iconRetinaUrl: markerIconRetinaUrl,
  shadowUrl: markerShadowUrl,
});

interface MapContainerProps {
  attractionPoints: AttractionPoint[];
  zones: Zone[];
  isochrones?: IsochroneFeature[];
  optimalArea?: MultiPolygon | null;
  onMapClick: (lat: number, lng: number) => void;
  onDeletePoint?: (id: number) => void;
  flat?: {lat:number,lng:number} | null;
  selectedPoint?: {lat: number, lng: number} | null;
  className?: string;
}

export function MapContainer({ attractionPoints, zones, isochrones = [], optimalArea = null, onMapClick, onDeletePoint, selectedPoint, flat, className }: MapContainerProps) {
  // Kept in a ref so marker rebuilding doesn't depend on callback identity.
  const onDeletePointRef = useRef(onDeletePoint);
  onDeletePointRef.current = onDeletePoint;
  const mapRef = useRef<L.Map | null>(null);
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const markersRef = useRef<L.Marker[]>([]);
  const zonesRef = useRef<L.Circle[]>([]);
  const geoLayersRef = useRef<L.GeoJSON[]>([]);
  const selectedMarkerRef = useRef<L.Marker | null>(null);

  // Initialize map
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    // Moscow center coordinates
    // Default zoom buttons sit top-left, hidden under the header and panel —
    // move them to the top-right (CSS pushes them below the header).
    mapRef.current = L.map(mapContainerRef.current, { zoomControl: false })
      .setView([55.7558, 37.6176], 11);
    L.control.zoom({ position: "topright" }).addTo(mapRef.current);
    // Drop Leaflet's own prefix (it carries a flag icon). The OpenStreetMap
    // credit below stays — it is required by the map data licence.
    mapRef.current.attributionControl.setPrefix(false);
    mapRef.current.attributionControl.addAttribution(
      '<a href="https://dev.2gis.ru" target="_blank" rel="noreferrer">2ГИС</a>',
    );

    // Basemap. Raster tiles by default, which every visitor can load; the
    // vector style only when one is configured, and only once its own server
    // has answered — a straight switch to it showed an empty grey screen to
    // everyone whose network could not reach that host, with the zones
    // floating over nothing.
    //
    // VITE_MAP_TILE_URL and VITE_MAP_ATTRIBUTION override the raster source.
    // The credits are licence conditions, not decoration.
    let cancelled = false;

    const raster = L.tileLayer(
      import.meta.env.VITE_MAP_TILE_URL || RASTER_TILE_URL,
      {
        attribution:
          import.meta.env.VITE_MAP_ATTRIBUTION || RASTER_ATTRIBUTION,
        maxZoom: 19,
      },
    ).addTo(mapRef.current);

    void upgradeToVectorBasemap().then((style) => {
      const map = mapRef.current;
      if (cancelled || !map || !style) return;
      const gl = L.maplibreGL({ style }).addTo(map).getMaplibreMap();
      gl.on("load", () => {
        preferRussianLabels(gl);
        // Only now: until the vector map has drawn something, removing the
        // raster underneath would flash the empty page through.
        map.removeLayer(raster);
      });
    });

    return () => {
      cancelled = true;
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
      }
    };
  }, []); // Убираем onMapClick из зависимостей

  // Separate effect for handling map clicks  
  useEffect(() => {
    if (!mapRef.current) return;

    const handleMapClick = (e: L.LeafletMouseEvent) => {
      onMapClick(e.latlng.lat, e.latlng.lng);
      
    };

    mapRef.current.on('click', handleMapClick);

    return () => {
      mapRef.current?.off('click', handleMapClick);
    };
  }, [onMapClick]);

  // Update markers when attraction points change
  useEffect(() => {
    if (!mapRef.current) return;

    // Clear existing markers
    markersRef.current.forEach(marker => {
      mapRef.current?.removeLayer(marker);
    });
    markersRef.current = [];

    // Add new markers
    attractionPoints.forEach(point => {
      if (!mapRef.current) return;

      const typeEmojis: Record<string, string> = {
        'home': '🏠',
        'work': '🏢',
        'study': '🎓',
        'fitness': '💪',
        'hobby': '🎨',
        'family': '👨‍👩‍👧‍👦',
        'shopping': '🛍️',
        'other': '📍'
      };

      const typeNames: Record<string, string> = {
        'home': 'Дом',
        'work': 'Работа',
        'study': 'Учёба',
        'fitness': 'Фитнес',
        'hobby': 'Хобби',
        'family': 'Семья',
        'shopping': 'Покупки',
        'other': 'Другое'
      };

      const transportEmojis: Record<string, string> = {
        'public_transport': '🚇',
        'driving': '🚗',
        'walking': '🚶'
      };

      const emoji = typeEmojis[point.type] ?? '📍';
      const typeName = typeNames[point.type] ?? 'Другое';
      const arrival = String(point.arrivalHour).padStart(2, '0');
      const transportEmoji = transportEmojis[point.transport] ?? '🚇';

      const marker = L.marker([point.latitude, point.longitude]).addTo(mapRef.current);

      // Hover tooltip with the key parameters, so the user doesn't have to
      // remember what they set for each point.
      const tooltipContent = `
        <div style="font-weight:600">${emoji} ${typeName}</div>
        <div style="font-size:12px;color:#475569">${transportEmoji} до ${point.travelTimeMinutes} мин · к ${arrival}:00</div>
      `;
      marker.bindTooltip(tooltipContent, { direction: "top", offset: [0, -12] });

      // Popup with the point details and a delete action.
      const popupEl = document.createElement("div");
      popupEl.style.minWidth = "180px";
      const info = document.createElement("div");
      info.innerHTML = `
        <div style="font-weight:600">${emoji} ${typeName}</div>
        <div data-address style="font-size:13px;color:#475569;margin-top:2px"></div>
        <div style="font-size:12px;color:#64748b;margin-top:2px">
          ${transportEmoji} до ${point.travelTimeMinutes} мин · к ${arrival}:00
        </div>
      `;
      info.querySelector('[data-address]')!.textContent = point.address;
      popupEl.appendChild(info);

      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.textContent = "Удалить это место";
      deleteBtn.style.cssText =
        "margin-top:8px;width:100%;padding:6px 8px;border:1px solid #fecaca;background:#fef2f2;" +
        "color:#dc2626;border-radius:6px;font-size:13px;cursor:pointer";
      deleteBtn.onclick = () => {
        mapRef.current?.closePopup();
        onDeletePointRef.current?.(point.id);
      };
      popupEl.appendChild(deleteBtn);

      marker.bindPopup(popupEl);
      markersRef.current.push(marker);
    });
  }, [attractionPoints]);

  // Update zones when zones change
  useEffect(() => {
    if (!mapRef.current) return;

    // Clear existing zones
    zonesRef.current.forEach(zone => {
      mapRef.current?.removeLayer(zone);
    });
    zonesRef.current = [];

    // Add new zones
    zones.forEach(zone => {
      if (!mapRef.current) return;

      const circle = L.circle([zone.centerLatitude, zone.centerLongitude], {
        radius: zone.radiusMeters,
        color: "#b45309", fillColor: "#fbbf24", fillOpacity: 0.18,
        weight: 2, dashArray: "5 4", interactive: false,
      }).addTo(mapRef.current);

      zonesRef.current.push(circle);
    });
    if (zonesRef.current.length) {
      mapRef.current.fitBounds(L.featureGroup(zonesRef.current).getBounds(), { padding: [40, 40] });
    }
  }, [zones]);

  // Update isochrones (real travel-time areas) and the optimal intersection.
  useEffect(() => {
    if (!mapRef.current) return;

    // Clear existing geo layers
    geoLayersRef.current.forEach((layer) => {
      mapRef.current?.removeLayer(layer);
    });
    geoLayersRef.current = [];

    // Draw each point's reachability area as a thin outline
    isochrones.forEach((iso) => {
      if (!mapRef.current) return;
      const layer = L.geoJSON(iso.geometry, {
        // Let clicks pass through to the map so a point can be added inside
        // a zone.
        interactive: false,
        style: {
          color: "#2563EB",
          weight: 2,
          opacity: 0.9,
          fillColor: "#3B82F6",
          fillOpacity: 0.18,
        },
      }).addTo(mapRef.current);
      geoLayersRef.current.push(layer);
    });

    // Draw the optimal area (intersection of all isochrones) filled in green
    if (optimalArea) {
      const layer = L.geoJSON(optimalArea, {
        // Non-interactive so the user can click inside the green zone to add
        // a place there (the popup used to swallow those clicks).
        interactive: false,
        style: {
          color: "#059669",
          weight: 2,
          opacity: 0.9,
          fillColor: "#10B981",
          fillOpacity: 0.3,
        },
      }).addTo(mapRef.current);
      geoLayersRef.current.push(layer);
    }

    // Zoom the map to fit whatever was drawn (green area, or the blue zones
    // when there is no common area).
    if (geoLayersRef.current.length > 0) {
      try {
        const group = L.featureGroup(geoLayersRef.current);
        mapRef.current.fitBounds(group.getBounds(), { padding: [40, 40] });
      } catch {
        // ignore if bounds are invalid
      }
    }
  }, [isochrones, optimalArea]);

  // Update selected point marker and zoom
  useEffect(() => {
    if (!mapRef.current) return;

    // Remove existing selected marker
    if (selectedMarkerRef.current) {
      mapRef.current.removeLayer(selectedMarkerRef.current);
      selectedMarkerRef.current = null;
    }

    // Add new selected marker if point is selected
    if (selectedPoint) {
      const timer = setTimeout(() => {
        if (mapRef.current) {
          const currentZoom = mapRef.current.getZoom();
          const targetZoom = Math.max(currentZoom, 15); // Сохраняем текущий зум если он больше 15
          
          // Use flyTo for smooth animation
          try {
            mapRef.current.flyTo([selectedPoint.lat, selectedPoint.lng], targetZoom, {
              duration: 0.6,
              easeLinearity: 0.1
            });
          } catch (error) {
            // Fallback to instant view
            mapRef.current.setView([selectedPoint.lat, selectedPoint.lng], targetZoom);
          }
          mapRef.current.invalidateSize(); // Force map refresh
        }
      }, 100);
      // Create custom orange icon for selected point
      const orangeIcon = L.divIcon({
        className: 'selected-point-marker',
        html: `
          <div style="
            width: 20px;
            height: 20px;
            background: #F97316;
            border: 3px solid white;
            border-radius: 50%;
            box-shadow: 0 2px 8px rgba(0,0,0,0.3);
            animation: pulse 2s infinite;
          "></div>
          <style>
            @keyframes pulse {
              0% { transform: scale(1); }
              50% { transform: scale(1.2); }
              100% { transform: scale(1); }
            }
          </style>
        `,
        iconSize: [26, 26],
        iconAnchor: [13, 13]
      });

      selectedMarkerRef.current = L.marker([selectedPoint.lat, selectedPoint.lng], {
        icon: orangeIcon,
        zIndexOffset: 1000
      }).addTo(mapRef.current);

      // Add popup with coordinates
      selectedMarkerRef.current.bindPopup(`
        <div class="p-2">
          <div class="font-medium text-orange-600">📍 Выбранная точка</div>
          <div class="text-sm text-slate-600 mt-1">
            ${selectedPoint.lat.toFixed(4)}, ${selectedPoint.lng.toFixed(4)}
          </div>

        </div>
      `);
      return () => clearTimeout(timer);
    }
  }, [selectedPoint]);

  useEffect(()=>{
    const map = mapRef.current;
    if (!map || !flat) return;
    const icon=L.divIcon({
      className:"checked-address",
      iconSize:[32,32],
      html:'<svg width="32" height="32" viewBox="0 0 32 32"><circle cx="16" cy="16" r="15" fill="#4338ca" stroke="white" stroke-width="2"/><path d="M7 16 16 8 25 16 M10 14V23H22V14 M15 23V18H17V23" fill="none" stroke="white" stroke-width="2"/></svg>'
    });
    const pos = L.latLng(flat.lat,flat.lng);
    const marker = L.marker(pos,{icon,title:"Проверяемый адрес",zIndexOffset:950}).addTo(map).bindPopup("Проверяемый адрес");
    map.flyTo(pos, Math.max(map.getZoom(),15), {duration:0.6});
    return ()=>{marker.remove();};
  },[flat]);

  // Handle window resize
  useEffect(() => {
    const handleResize = () => {
      if (mapRef.current) {
        mapRef.current.invalidateSize();
      }
    };

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  return (
    <div 
      ref={mapContainerRef}
      className={cn("h-full w-full", className)}
    />
  );
}
