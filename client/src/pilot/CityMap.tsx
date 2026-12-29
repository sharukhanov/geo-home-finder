import L from "leaflet";
import { useEffect, useRef, useState } from "react";
import type { GeocodeResult } from "@/lib/map-utils";
import { pointColor, type Area, type Point } from "./model";

type Props = {
  children?: React.ReactNode;
  points: Point[];
  area?: Area;
  selected?: GeocodeResult;
  checking: boolean;
  picking: boolean;
  preview: boolean;
  showContours: boolean;
  onPick: (point: GeocodeResult) => void;
  onEdit: (point: Point) => void;
  center?: [number, number];
};

function pin(text: string, color: string, index?: number) {
  const node = document.createElement("div");
  node.className = "pin-content";
  node.style.setProperty("--pin", color);
  const icon = document.createElement("b");
  icon.textContent = index ? String(index) : "•";
  const title = document.createElement("span");
  title.textContent = text;
  node.append(icon, title);
  return L.divIcon({ className: "pilot-pin", html: node, iconSize: [32, 36], iconAnchor: [16, 35] });
}

export default function CityMap(props: Props) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map>();
  const callbacks = useRef(props);
  callbacks.current = props;
  const [unavailable, setUnavailable] = useState(false);
  const { points, area, selected, checking, preview, center, showContours } = props;
  useEffect(() => {
    const el = container.current!;
    const m = (map.current = L.map(el, {
      zoomControl: false,
      attributionControl: true,
      zoomSnap: 0.5,
    }).setView([55.746, 37.578], 12));
    m.attributionControl.setPrefix(false);
    L.control.zoom({ position: "bottomright", zoomInTitle: "Приблизить", zoomOutTitle: "Отдалить" }).addTo(m);
    const tiles = L.tileLayer(
      import.meta.env.VITE_MAP_TILE_URL || "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
      {
        maxZoom: 19,
        attribution:
          import.meta.env.VITE_MAP_ATTRIBUTION ||
          '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      },
    ).addTo(m);
    tiles.on("load", () => setUnavailable(!el.querySelector(".leaflet-tile-loaded")));
    tiles.on("tileerror", () => {
      if (!el.querySelector(".leaflet-tile-loaded")) setUnavailable(true);
    });
    tiles.on("tileload", () => setUnavailable(false));
    m.on("click", ({ latlng: { lat, lng } }) =>
      callbacks.current.onPick({
        latitude: lat,
        longitude: lng,
        displayName: lat.toFixed(5) + ", " + lng.toFixed(5),
      }),
    );
    const observer = new ResizeObserver(() => m.invalidateSize({ animate: false }));
    observer.observe(el);
    return () => {
      observer.disconnect();
      m.remove();
      map.current = undefined;
    };
  }, []);
  useEffect(() => {
    const m = map.current!;
    m.invalidateSize({ animate: false });
    const layer = L.featureGroup().addTo(m);
    if (area?.optimalArea) {
      L.geoJSON(area.optimalArea, {
        interactive: false,
        style: {
          color: "#36ffc1",
          weight: 3,
          fillOpacity: 0.4,
          dashArray: preview && !showContours ? "8 4" : undefined,
        },
      }).addTo(layer);
    }
    if (area && showContours) {
      area.isochrones.forEach(({ pointId, geometry }) => {
        const index = points.findIndex((point) => point.id === pointId);
        if (index < 0) return;
        const color = pointColor(index);
        L.geoJSON(geometry, {
          interactive: false,
          style: {
            weight: 2,
            color,
            dashArray: "6 5",
            fillColor: color,
            fillOpacity: area.optimalArea ? 0.04 : 0.1,
          },
        }).addTo(layer);
      });
    }
    points.forEach((point, i) => {
      const marker = L.marker([point.latitude, point.longitude], {
        icon: pin(point.name, showContours ? pointColor(i) : "#41f8bf", i + 1),
        title: "Изменить · " + point.name,
        alt: point.name,
      }).addTo(layer);
      marker.getElement()?.setAttribute("aria-label", "Изменить · " + point.name);
      marker.on("click", () => callbacks.current.onEdit(point));
    });
    if (selected) {
      const latlng: [number, number] = [selected.latitude, selected.longitude];
      L.marker(latlng, {
        icon: pin(checking ? "Адрес" : "Выбрано", "#ffd081"),
        interactive: false,
        keyboard: false,
        zIndexOffset: 2000,
      }).addTo(layer);
      m.setView(latlng, Math.max(13, m.getZoom()), { animate: false });
    } else if (points.length) {
      const bounds =
        !showContours && area?.optimalArea && points.length > 1
          ? L.geoJSON(area.optimalArea).getBounds()
          : layer.getBounds();
      m.fitBounds(bounds, {
        animate: false,
        paddingTopLeft: [26, Math.min(92, m.getSize().y / 3)],
        paddingBottomRight: [showContours ? 26 : Math.min(86, m.getSize().x / 4), 48],
        maxZoom: showContours ? 14 : 16,
      });
    } else m.setView(center || [55.746, 37.578], 12, { animate: false });
    return () => {
      layer.remove();
    };
  }, [points, area, selected, checking, preview, center, showContours]);
  useEffect(() => {
    if (!center || (callbacks.current.points.length && !callbacks.current.picking)) return;
    map.current?.setView(center, 12, { animate: false });
  }, [center]);
  return (
    <div className={"city" + (props.picking ? " picking" : "")}>
      <svg aria-hidden className="map-filter" width="0" height="0">
        <filter id="night" colorInterpolationFilters="sRGB">
          <feColorMatrix
            type="matrix"
            values="-.27 -.34 -.19 0 .845   -.35 -.41 -.14 0 1   -.63 -.38 .04 0 1.125   0 0 0 1 0"
          />
        </filter>
      </svg>
      <div className="map" ref={container} aria-label="Карта. Выберите точку или воспользуйтесь поиском" />
      {unavailable && <span className="tile-error">Не удалось загрузить карту. Проверьте подключение.</span>}
      {props.children}
    </div>
  );
}
