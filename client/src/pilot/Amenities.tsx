import { useEffect, useMemo, useRef, useState } from "react";
import {
  Trees,
  ShoppingBasket,
  GraduationCap,
  Baby,
  Dumbbell,
  Hospital,
  Pill,
  BusFront,
  Ticket,
  ShoppingBag,
  Popcorn,
  Drama,
  Landmark,
  Gamepad2,
  FerrisWheel,
  Music2,
  ChevronRight,
  ArrowLeft,
  X,
} from "lucide-react";
import L from "leaflet";
import type { MultiPolygon } from "geojson";
import {
  groupPlaces,
  collect,
  tilesFor,
  loadTile,
  source,
  type Category,
  type Venue,
  type Place,
} from "./places";

const groups: [Category, string, typeof Trees][] = [
  ["parks", "Парки", Trees],
  ["food", "Магазины", ShoppingBasket],
  ["kids", "Детские сады", Baby],
  ["school", "Школы", GraduationCap],
  ["sports", "Спорт", Dumbbell],
  ["transport", "Транспорт", BusFront],
  ["health", "Медицина", Hospital],
  ["pharmacy", "Аптеки", Pill],
  ["entertainment", "Развлечения", Ticket],
];

const venues: [Venue | "entertainment", string, typeof Trees][] = [
  ["entertainment", "Все места", Ticket],
  ["malls", "Торговые центры", ShoppingBag],
  ["cinemas", "Кинотеатры", Popcorn],
  ["theatres", "Театры", Drama],
  ["culture", "Музеи и галереи", Landmark],
  ["games", "Игры и квесты", Gamepad2],
  ["family", "Семейный досуг", FerrisWheel],
  ["nightlife", "Ночные клубы", Music2],
];

function placeTitle({ venueLabel, displayName }: Place) {
  return venueLabel && venueLabel !== displayName ? venueLabel + " — " + displayName : displayName;
}

function markers(map: L.Map, places: Place[], icon: SVGElement, label: string) {
  const layer = L.layerGroup().addTo(map);
  function reserve() {
    const el = map.getContainer(),
      aside = el.closest(".pilot")?.querySelector("aside");
    return aside && parseFloat(getComputedStyle(el).getPropertyValue("--reserve"))
      ? Math.max(0, el.getBoundingClientRect().right - aside.getBoundingClientRect().left)
      : 0;
  }
  function draw() {
    layer.clearLayers();
    // Anchor groups on a real POI, so the marker never lands in a hole of the zone.
    const zoom = map.getZoom();
    const groups = groupPlaces(places, (p) => map.project([p.latitude, p.longitude], zoom));
    for (const cell of groups) {
      const p = cell[0],
        latlng = L.latLng(p.latitude, p.longitude);
      const many = cell.length > 1;
      const node = document.createElement("span");
      if (many) node.textContent = String(cell.length);
      else node.append(icon.cloneNode(true));
      const title = many ? label + " (" + cell.length + ")" : placeTitle(p);
      const marker = L.marker(latlng, {
        icon: L.divIcon({ className: "poi-marker", html: node, iconSize: [34, 34] }),
        title,
        alt: title,
        bubblingMouseEvents: false,
      }).addTo(layer);
      marker.getElement()?.setAttribute("aria-label", title);
      if (many && zoom < map.getMaxZoom()) {
        marker.on("click", () => {
          const next = Math.min(zoom + 2, map.getMaxZoom());
          map.setView(map.unproject(map.project(latlng, next).add([reserve() / 2, 0]), next), next, {
            animate: false,
          });
        });
      } else {
        const content = document.createElement("div");
        const category = document.createElement("small");
        category.textContent = !many && p.venueLabel && p.venueLabel !== p.displayName ? p.venueLabel : label;
        content.append(category);
        for (const place of cell) {
          const name = document.createElement("strong");
          name.textContent = many ? placeTitle(place) : place.displayName;
          content.append(name);
        }
        marker.bindPopup(content, {
          className: "poi-description",
          maxWidth: 215,
          offset: [0, -12],
          autoPanPaddingTopLeft: L.point(14, 58),
          autoPanPaddingBottomRight: L.point(reserve() + 16, 24),
        });
      }
    }
  }
  draw();
  map.on("zoomend", draw);
  return () => {
    map.off("zoomend", draw);
    layer.remove();
  };
}

const pageSize = 56;
export default function Amenities({
  map,
  area,
  close,
  reframe,
}: {
  map: L.Map;
  area: MultiPolygon;
  close: () => void;
  reframe: () => void;
}) {
  const [category, select] = useState<Category | Venue>("parks");
  const previous = useRef<Category | Venue>("parks");
  const leisure = venues.some(([id]) => id === category);
  const options = leisure ? venues : groups;
  const heading = leisure ? "Развлечения" : "Что есть в этой зоне?";
  const [status, setStatus] = useState<"loading" | "ready" | "failed" | "large" | "more">("loading");
  const [items, setItems] = useState<Place[]>([]);
  const [attempt, retry] = useState(0);
  const [progress, setProgress] = useState([0, 0]);
  const loaded = useRef(new Set<string>());
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const ctrl = new AbortController(),
      signal = ctrl.signal;
    async function load() {
      setStatus("loading");
      let tiles;
      try {
        tiles = tilesFor(area);
      } catch {
        setStatus("large");
        return;
      }
      const pending = tiles.filter((t) => !loaded.current.has(t.x + "/" + t.y)).slice(0, pageSize);
      setProgress([loaded.current.size, tiles.length]);
      const url = await source(signal);
      let failures = 0;
      async function worker() {
        while (!signal.aborted && pending.length && failures < 5) {
          const t = pending.shift()!;
          try {
            const places = await loadTile(url, t, signal);
            if (signal.aborted) return;
            const hits = collect(area, [places]);
            loaded.current.add(t.x + "/" + t.y);
            if (hits.length)
              setItems((prev) => {
                const unique = new Map(prev.map((p) => [p.id, p]));
                for (const p of hits) unique.set(p.id, p);
                return Array.from(unique.values());
              });
            setProgress([loaded.current.size, tiles.length]);
          } catch {
            failures++;
          }
        }
      }
      await Promise.all(Array.from({ length: 5 }, worker));
      if (!signal.aborted)
        setStatus(failures ? "failed" : loaded.current.size < tiles.length ? "more" : "ready");
    }
    load().catch(() => {
      if (!signal.aborted) setStatus("failed");
    });
    return () => ctrl.abort();
  }, [area, attempt]);

  const label = options.find((g) => g[0] === category)![1];
  const buckets = useMemo(() => {
    const data = new Map<Category | Venue, Place[]>();
    for (const [id] of [...groups, ...venues]) data.set(id, []);
    for (const place of items) {
      data.get(place.category)!.push(place);
      if (place.venue) data.get(place.venue)!.push(place);
    }
    return data;
  }, [items]);
  const active = buckets.get(category)!;
  function choose(id: Category | Venue) {
    if (!leisure && id === "entertainment") previous.current = category;
    select(id);
    reframe();
  }
  useEffect(() => {
    const container = grid.current?.closest("aside");
    if (container) container.scrollTop = 0;
  }, [leisure]);
  useEffect(() => {
    const icon = grid.current?.querySelector<SVGElement>('button[aria-pressed="true"] svg');
    if (icon) return markers(map, active, icon, label);
  }, [map, active, label]);

  return (
    <section className="amenities" aria-label={heading}>
      <div className="amenities-heading">
        {leisure && (
          <button aria-label="Назад к инфраструктуре" onClick={() => choose(previous.current)}>
            <ArrowLeft size={20} />
          </button>
        )}
        <h2>{heading}</h2>
        <button onClick={close} aria-label="Закрыть инфраструктуру">
          <X size={20} />
        </button>
      </div>
      <div className="poi-grid" ref={grid}>
        {options.map(([id, text, Icon]) => {
          const count = buckets.get(id)!.length;
          const drillDown = !leisure && id === "entertainment";
          return (
            <button
              key={id}
              className={drillDown ? "leisure-entry" : undefined}
              onClick={() => choose(id)}
              aria-pressed={drillDown ? undefined : category === id}
            >
              <Icon size={18} />
              <span>{text}</span>
              <b>{status === "ready" ? count : count ? count + "+" : "…"}</b>
              {drillDown && <ChevronRight size={17} />}
            </button>
          );
        })}
      </div>
      <div className="poi-info" role="status">
        {status === "loading" && (
          <>Ищем объекты в зоне… {progress[1] > 0 && Math.floor((100 * progress[0]) / progress[1]) + "%"}</>
        )}
        {status === "large" && "Зона слишком велика. Уменьшите время в пути."}
        {status === "failed" && (
          <>
            Часть данных недоступна. <button onClick={() => retry((i) => i + 1)}>Повторить</button>
          </>
        )}
        {status === "more" && (
          <>
            Загружена часть зоны. <button onClick={() => retry((i) => i + 1)}>Загрузить ещё</button>
          </>
        )}
        {status === "ready" &&
          (!active.length
            ? "В этой категории на карте нет меток внутри зоны."
            : category === "food"
              ? "Показаны продуктовые магазины. Нажмите на метку, чтобы узнать больше."
              : "Нажмите на число, чтобы приблизить, или на значок, чтобы узнать название.")}
      </div>
      <small>
        По меткам{" "}
        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
          © OpenStreetMap
        </a>{" "}
        внутри зоны. Список может быть неполным.
      </small>
    </section>
  );
}
