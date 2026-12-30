import { addVector, drawZones } from "./basemap";
import L from "leaflet";
import { useEffect, useRef, useState } from "react";
import type { GeocodeResult } from "@/lib/map-utils";
import { pointColor, type Area, type Point } from "./model";

type Props = {
  reframe: number;
  children?: React.ReactNode;
  points: Point[];
  area?: Area;
  selected?: GeocodeResult;
  checking: boolean;
  picking: boolean;
  preview: boolean;
  showContours: boolean;
  collapsed: boolean;
  editing: boolean;
  editingId?: number;
  cityJump: boolean;
  onGroup: (points: Point[]) => void;
  onPick: (point: GeocodeResult) => void;
  onEdit: (point: Point) => void;
  center?: [number, number];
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
  const lastFrame = useRef(props.reframe);
  const callbacks = useRef(props);
  callbacks.current = props;
  const [vector, setVector] = useState<import("maplibre-gl").Map>();
  const wasEditing = useRef(false);
  const [unavailable, setUnavailable] = useState(false);
  const { points, area, selected, checking, preview, center, showContours, collapsed } = props;
  useEffect(() => {
    const el = container.current!;
    const m = (map.current = L.map(el, {
      zoomControl: false,
      attributionControl: true,
      zoomSnap: 0.1,
    }).setView([55.746, 37.578], 12));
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
    const cleanupVector = addVector(m, tiles, setVector);
    m.on("click", ({ latlng: { lat, lng } }) =>
      callbacks.current.onPick({
        latitude: lat,
        longitude: lng,
        displayName: lat.toFixed(5) + ", " + lng.toFixed(5),
      }),
    );
    return () => {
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
    const resetFrame = props.reframe !== lastFrame.current;
    lastFrame.current = props.reframe;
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
      if (p.id === props.editingId) return;
      const key = p.latitude.toFixed(5) + "," + p.longitude.toFixed(5);
      groups.set(key, [...(groups.get(key) ?? []), p]);
    });
    groups.forEach((group) => {
      const point = group[0],
        i = points.indexOf(point);
      const multiple = group.length > 1;
      const title =
        props.editing || checking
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
        if (cb.editing || cb.checking)
          cb.onPick({ latitude: point.latitude, longitude: point.longitude, displayName: point.address });
        else if (multiple) cb.onGroup(group);
        else cb.onEdit(point);
      });
    });
    if (selected) {
      L.marker([selected.latitude, selected.longitude], {
        icon: pin(checking ? "Адрес" : "Выбрано", checking ? "var(--address-color, #b6c6d6)" : "#65eac1"),
        interactive: false,
        keyboard: false,
        zIndexOffset: 2000,
      }).addTo(layer);
    }
    const bounds =
      !showContours && area?.optimalArea && points.length > 1
        ? L.geoJSON(area.optimalArea).getBounds()
        : layer.getBounds();
    // The map extends under the floating panel. Only fit into unobstructed space.
    const element = m.getContainer();
    const moving = wasEditing.current && props.editing && !!selected && !resetFrame;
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
        : L.latLng(center || [55.746, 37.578]);
      // Keep the user's framing while picking a home or waiting for the new polygons.
      if (!selected && !props.cityJump && (props.picking || (points.length && !area && !resetFrame))) return;
      if (selected || !bounds.isValid() || props.cityJump) {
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
        m.fitBounds(bounds, {
          animate: false,
          paddingTopLeft: [narrow ? 16 : 56, Math.min(narrow ? 109 : 128, h * 0.35)],
          paddingBottomRight: [right + (narrow ? 20 : 52), Math.min(narrow ? 83 : 98, h * 0.23)],
          maxZoom: showContours ? 14 : 16,
        });
      }
    }
    frame();
    const observer = new ResizeObserver(frame);
    observer.observe(element);
    return () => {
      observer.disconnect();
      layer.remove();
    };
  }, [
    points,
    area,
    selected,
    checking,
    preview,
    center,
    showContours,
    collapsed,
    props.cityJump,
    props.picking,
    props.reframe,
    props.editing,
    props.editingId,
  ]);
  return (
    <div className={"city" + (props.picking ? " picking" : "")}>
      <svg aria-hidden className="map-filter" width="0" height="0">
        <filter id="night" colorInterpolationFilters="sRGB">
          <feColorMatrix
            type="matrix"
            values="-.38 -.35 -.19 0 .966  -.64 -.28 -.12 0 1.122  -1.02 -.16 .09 0 1.214  0 0 0 1 0"
          />
          <feComponentTransfer>
            <feFuncR type="table" tableValues="0.03 0.10 0.14 0.21 0.38 0.67 0.84 0.95 1" />
            <feFuncG type="table" tableValues="0.07 0.14 0.21 0.30 0.49 0.74 0.9 0.98 1" />
            <feFuncB type="table" tableValues="0.1 0.19 0.28 0.38 0.56 0.79 0.94 1 1" />
          </feComponentTransfer>
        </filter>
      </svg>
      <div
        className="map"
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
