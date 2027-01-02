import { addVector, drawZones } from "./basemap";

import L from "leaflet";
import { useEffect, useRef, useState } from "react";
import type { GeocodeResult } from "@/lib/map-utils";
import { pointColor, type Area, type Point } from "./model";

type Props = {
  onReady: (map: L.Map) => void;
  browsing: boolean;
  children?: React.ReactNode;
  points: Point[];
  area?: Area;
  selected?: GeocodeResult;
  picking: boolean;
  preview: boolean;
  showContours: boolean;
  collapsed: boolean;
  editing: boolean;
  editingId?: number;
  onGroup: (points: Point[]) => void;
  onPick: (point: GeocodeResult) => void;
  onEdit: (point: Point) => void;
};

function pin(text: string, color: string, index?: number | string) {
  const node = document.createElement("div");
  node.className = "pin-content";
  node.style.setProperty("--pin", color);
  const icon = document.createElement("b");
  if (index) icon.textContent = String(index);
  else node.classList.add("selected-pin");
  const title = document.createElement("span");
  title.textContent = text;
  node.append(icon);
  if (index) node.append(title);
  return L.divIcon({ className: "pilot-pin", html: node, iconSize: [32, 36], iconAnchor: [16, 35] });
}

export default function CityMap(props: Props) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map>();
  const callbacks = useRef(props);
  callbacks.current = props;
  const [vector, setVector] = useState<import("maplibre-gl").Map>();
  const wasEditing = useRef(false);
  const [unavailable, setUnavailable] = useState(false);
  const { points, area, selected, preview, showContours, collapsed } = props;
  useEffect(() => {
    const el = container.current!;
    const m = (map.current = L.map(el, {
      zoomControl: false,
      attributionControl: true,
      zoomSnap: 0.1,
    }).setView([55.746, 37.578], 12));
    props.onReady(m);
    m.attributionControl.setPrefix(false);
    L.control.zoom({ position: "bottomleft", zoomInTitle: "Приблизить", zoomOutTitle: "Отдалить" }).addTo(m);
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
    let cleanupVector = addVector(m, tiles, setVector);
    const retryMap = () => {
      // The same provider serves both the map and the places. Keep a working vector layer.
      if (!m.hasLayer(tiles)) return;
      cleanupVector();
      cleanupVector = addVector(m, tiles, setVector);
    };
    m.on("retry-basemap", retryMap);
    window.addEventListener("online", retryMap);
    m.on(
      "click",
      ({ latlng: { lat, lng } }) =>
        !callbacks.current.browsing &&
        callbacks.current.onPick({
          latitude: lat,
          longitude: lng,
          displayName: lat.toFixed(5) + ", " + lng.toFixed(5),
        }),
    );
    return () => {
      window.removeEventListener("online", retryMap);
      m.off("retry-basemap", retryMap);
      cleanupVector();
      m.remove();
      map.current = undefined;
    };
  }, []);
  useEffect(() => {
    if (vector) drawZones(vector, area, points, showContours, preview);
  }, [vector, area, points, showContours, preview]);
  useEffect(() => {
    const m = map.current!;
    m.invalidateSize({ animate: false });
    const layer = L.featureGroup().addTo(m);
    // Match the polygon used for point containment even at low zoom.
    const geometryStyle: L.PolylineOptions = { smoothFactor: 0 };
    if (area?.optimalArea) {
      L.geoJSON(area.optimalArea, {
        interactive: false,
        style: { ...geometryStyle, color: "#051e26", weight: 5.5, opacity: 0.88, fill: false },
      }).addTo(layer);
      L.geoJSON(area.optimalArea, {
        interactive: false,
        style: {
          ...geometryStyle,
          color: "#54ffd0",
          fillColor: "#16e7a5",
          weight: 3,
          fillOpacity: 0.235,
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
            ...geometryStyle,
            weight: 1.8,
            opacity: 0.86,
            color,
            dashArray: "5 6",
            fillColor: color,
            fillOpacity: area.optimalArea ? 0.015 : 0.1,
          },
        }).addTo(layer);
      });
    }
    const middle = L.latLngBounds(points.map((p) => L.latLng(p.latitude, p.longitude)));
    const groups = new Map<string, Point[]>();
    points.forEach((p) => {
      if (props.browsing || p.id === props.editingId) return;
      const key = p.latitude.toFixed(5) + "," + p.longitude.toFixed(5);
      groups.set(key, [...(groups.get(key) ?? []), p]);
    });
    groups.forEach((group) => {
      const point = group[0],
        i = points.indexOf(point);
      const multiple = group.length > 1;
      const title = props.editing
        ? "Выбрать адрес " + point.address
        : multiple
          ? "Точки по этому адресу — " + group.map((p) => p.name).join(", ")
          : "Изменить точку " + point.name;
      const marker = L.marker([point.latitude, point.longitude], {
        icon: multiple
          ? pin("Точек — " + group.length, "#c0d8e6", "×" + group.length)
          : pin(point.name, pointColor(i), i + 1),
        title,
        alt: point.name,
      }).addTo(layer);
      if (point.longitude < middle.getCenter().lng) marker.getElement()?.classList.add("label-left");
      marker.getElement()?.setAttribute("aria-label", title);
      marker.on("click", () => {
        const cb = callbacks.current;
        if (cb.editing)
          cb.onPick({ latitude: point.latitude, longitude: point.longitude, displayName: point.address });
        else if (multiple) cb.onGroup(group);
        else cb.onEdit(point);
      });
    });
    if (selected) {
      L.marker([selected.latitude, selected.longitude], {
        icon: pin("Выбрано", "#65eac1"),
        interactive: false,
        keyboard: false,
        zIndexOffset: 2000,
      }).addTo(layer);
    }
    const bounds =
      !showContours && area?.optimalArea && (points.length > 1 || props.browsing)
        ? L.geoJSON(area.optimalArea).getBounds()
        : layer.getBounds();
    // The map extends under the floating panel. Only fit into unobstructed space.
    const element = m.getContainer();
    const moving = wasEditing.current && props.editing && !!selected;
    wasEditing.current = props.editing && !!selected;
    function frame() {
      m.invalidateSize({ animate: false });
      const { x: w, y: h } = m.getSize();
      const spare = collapsed ? 0 : parseFloat(getComputedStyle(element).getPropertyValue("--reserve")) || 0;
      const panel = element.closest(".pilot")?.querySelector("aside");
      const right =
        spare && panel ? element.getBoundingClientRect().right - panel.getBoundingClientRect().left : 0;
      const destination = selected
        ? L.latLng(selected.latitude, selected.longitude)
        : L.latLng([55.746, 37.578]);
      // Keep the user's framing while picking a home or waiting for the new polygons.
      if (!selected && (props.picking || (points.length && !area))) return;
      if (selected || !bounds.isValid()) {
        if (moving) {
          m.panInside(destination, {
            animate: false,
            paddingTopLeft: [32, 48],
            paddingBottomRight: [right + 32, 28],
          });
          return;
        }
        const zoom = selected ? Math.max(m.getZoom(), 14) : 12;
        const pos = m.project(destination, zoom).add([right / 2, 0]);
        m.setView(m.unproject(pos, zoom), zoom, { animate: false });
      } else {
        const narrow = w - right < 570;
        const legend = element.parentElement?.querySelector(".map-status");
        const top = legend
          ? legend.getBoundingClientRect().bottom - element.getBoundingClientRect().top + (narrow ? 10 : 24)
          : 60;
        // The colour key can use more than half of a short phone's map.
        // Reserve room below it for the contours and the bottom controls.
        const bottom = Math.min(narrow ? 68 : 98, h * 0.23);
        const topLimit = narrow ? Math.max(0, h - bottom - 90) : h * 0.48;
        m.fitBounds(bounds, {
          animate: false,
          paddingTopLeft: [narrow ? 16 : 56, Math.min(top, topLimit)],
          paddingBottomRight: [right + (narrow ? 20 : 52), bottom],
          maxZoom: showContours ? 14 : 16,
        });
      }
    }
    frame();
    // Keep the inspected neighbourhood in view when the mobile filter panel changes height.
    let width = element.clientWidth;
    const observer = new ResizeObserver(() => {
      if (props.browsing && element.clientWidth === width) m.invalidateSize({ animate: false });
      else frame();
      width = element.clientWidth;
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      layer.remove();
    };
  }, [
    points,
    area,
    selected,
    preview,
    showContours,
    collapsed,
    props.browsing,
    props.picking,
    props.editing,
    props.editingId,
  ]);
  return (
    <div className={"city" + (props.picking ? " picking" : "")}>
      <div
        className="map"
        data-credits="fixed"
        data-basemap={vector ? "vector" : "raster"}
        ref={container}
        aria-label="Карта. Выберите точку или воспользуйтесь поиском"
      />
      {unavailable && !vector && (
        <span className="tile-error">Не удалось загрузить карту. Проверьте подключение.</span>
      )}
      {props.children}
    </div>
  );
}
