import { measured } from "./metrics";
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
  Utensils,
  Coffee,
  CupSoda,
  Soup,
  Pizza,
  Store,
  Croissant,
  Beer,
  ChevronRight,
  ArrowLeft,
  RotateCcw,
  X,
} from "lucide-react";
import type L from "leaflet";
import { markers, type MarkerKey } from "./poiMarkers";
import type { MultiPolygon } from "geojson";
import {
  countFilters,
  filterOf,
  toggleFilters,
  collect,
  tilesFor,
  loadTile,
  source,
  type Category,
  type PlaceFilter as Filter,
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
  ["dining", "Где поесть", Utensils],
];

type Option = [Filter, string, typeof Trees];
const venues: Option[] = [
  ["entertainment", "Все места", Ticket],
  ["malls", "Торговые центры", ShoppingBag],
  ["cinemas", "Кинотеатры", Popcorn],
  ["theatres", "Театры", Drama],
  ["culture", "Музеи и галереи", Landmark],
  ["games", "Игры и квесты", Gamepad2],
  ["family", "Семейный досуг", FerrisWheel],
  ["nightlife", "Ночные клубы", Music2],
];

const dining: Option[] = [
  ["dining", "Все места", Utensils],
  ["cafes", "Кафе", CupSoda],
  ["restaurants", "Рестораны", Soup],
  ["coffee", "Кофейни", Coffee],
  ["quick", "Фастфуд", Pizza],
  ["courts", "Фуд-корты", Store],
  ["bakeries", "Пекарни и десерты", Croissant],
  ["bars", "Бары и пабы", Beer],
];

const sections = new Map<Filter, Option[]>([
  ["entertainment", venues],
  ["dining", dining],
]);
const optionsById = new Map<Filter, Option>();
for (const option of [...venues, ...dining, ...groups]) optionsById.set(option[0], option);
const colors: Record<Filter, string> = {
  parks: "#78e79c",
  food: "#70c6ff",
  kids: "#ffb5d8",
  school: "#cdb1ff",
  sports: "#ffd85f",
  transport: "#5ee4e8",
  health: "#ff8c90",
  pharmacy: "#b4e970",
  dining: "#ffc882",
  entertainment: "#cdb1ff",
  cafes: "#f9df75",
  coffee: "#ffad64",
  restaurants: "#ff8581",
  quick: "#ffc3af",
  courts: "#b9c9ff",
  bakeries: "#ffa7d4",
  bars: "#d09bff",
  malls: "#91adff",
  cinemas: "#e797ff",
  theatres: "#ff799c",
  culture: "#73e4d3",
  games: "#be99ff",
  family: "#dae66f",
  nightlife: "#efa2c4",
};
function readFilters() {
  const raw = new URLSearchParams(location.search).get("poi") ?? "";
  return Array.from(
    new Set(
      raw
        .split(",")
        .filter((id): id is Filter => optionsById.has(id as Filter) && !sections.has(id as Filter)),
    ),
  );
}
function updateFilters(ids: Filter[] | null) {
  const url = new URL(location.href);
  if (ids) url.searchParams.set("poi", ids.join(","));
  else url.searchParams.delete("poi");
  history.replaceState(history.state, "", url);
}

const guidance: Partial<Record<Filter, string>> = {
  coffee: "Кофейни определяем по типу и названию. Некоторые могут остаться в разделах «Кафе» и «Фастфуд».",
  food: "Показаны продуктовые магазины. Нажмите на метку, чтобы узнать больше.",
};
const placeCount = new Intl.PluralRules("ru");
function countLabel(count: number) {
  const form = placeCount.select(count);
  return form === "one" ? "место" : form === "few" ? "места" : "мест";
}

const pageSize = 56;
export default function Amenities({
  map,
  area,
  close,
}: {
  map: L.Map;
  area: MultiPolygon;
  close: () => void;
}) {
  const [selected, select] = useState<Filter[]>(readFilters);
  const [section, openSection] = useState<Filter | null>(null);
  const options = section ? sections.get(section)! : groups;
  const heading = section ? optionsById.get(section)![1] : "Что есть в этой зоне?";
  const legend = useRef<HTMLDivElement>(null);
  useEffect(() => {
    updateFilters(selected);
  }, [selected]);
  useEffect(() => () => updateFilters(null), []);
  const [status, setStatus] = useState<"loading" | "ready" | "failed" | "large" | "more">("loading");
  const [items, setItems] = useState<Place[]>([]);
  const [attempt, retry] = useState(0);
  const [progress, setProgress] = useState([0, 0]);
  const refreshSource = useRef(false);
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
      const url = await source(signal, refreshSource.current);
      refreshSource.current = false;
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

  const counts = useMemo(() => countFilters(items), [items]);
  const active = useMemo(() => {
    const filters = new Set(selected);
    return items.filter((p) => filters.has(filterOf(p)));
  }, [items, selected]);

  useEffect(() => {
    const container = grid.current?.closest("aside");
    if (container) container.scrollTop = 0;
  }, [section]);
  useEffect(() => {
    if (!legend.current || !selected.length) return;
    const keys = new Map<Filter, MarkerKey>();
    for (const id of selected) {
      const icon = legend.current.querySelector<SVGElement>('[data-filter="' + id + '"] svg')!;
      keys.set(id, { label: optionsById.get(id)![1], color: colors[id], icon });
    }
    return markers(map, active, keys);
  }, [map, active, selected]);
  function toggle(targets: Filter[]) {
    select((current) => toggleFilters(current, targets));
  }
  const totalLabel = active.length + " " + countLabel(active.length);
  const hint = selected.length === 1 ? guidance[selected[0]] : undefined;

  return (
    <section className="amenities" aria-label={heading}>
      <div className="amenities-heading">
        {section && (
          <button aria-label="Назад к инфраструктуре" onClick={() => openSection(null)}>
            <ArrowLeft size={20} />
          </button>
        )}
        <h2>{heading}</h2>
        <button onClick={close} aria-label="Закрыть инфраструктуру">
          <X size={20} />
        </button>
      </div>
      <div className="poi-selection">
        {!selected.length && <span>Выберите одну или несколько категорий</span>}
        <div ref={legend} className="poi-legend" aria-label="На карте" role="group">
          {selected.map((id) => {
            const [, label, Icon] = optionsById.get(id)!;
            return (
              <button
                key={id}
                data-filter={id}
                style={{ color: colors[id] }}
                aria-label={"Убрать с карты «" + label + "»"}
                onClick={() => toggle([id])}
              >
                <Icon size={17} />
                {label}
                <X size={13} />
              </button>
            );
          })}
        </div>
        {!!selected.length && (
          <button
            {...measured("clear")}
            className="poi-clear"
            title="Сбросить все фильтры"
            aria-label="Сбросить все фильтры"
            onClick={() => select([])}
          >
            <RotateCcw size={17} />
          </button>
        )}
      </div>
      <div className="poi-grid" ref={grid}>
        {options.map(([id, text, Icon]) => {
          const children = sections.get(id);
          const targets: Filter[] = children
            ? children.filter(([key]) => key !== id).map(([key]) => key)
            : [id];
          const count = targets.reduce((n, key) => n + (counts.get(key) ?? 0), 0);
          const chosen = targets.filter((key) => selected.includes(key)).length;
          const pressed = chosen === targets.length;
          const drillDown = !section && sections.has(id);
          const total = status === "ready" ? count : count ? count + "+" : "…";
          return (
            <button
              key={id}
              {...measured(
                section && section === id ? (id === "dining" ? "all_dining" : "all_entertainment") : id,
              )}
              className={drillDown ? "poi-section" : undefined}
              style={{ "--poi-color": colors[id] } as React.CSSProperties}
              onClick={() => (drillDown ? openSection(id) : toggle(targets))}
              aria-pressed={drillDown ? undefined : pressed}
            >
              <Icon size={18} />
              <span>{text}</span>
              <b>
                {drillDown && chosen ? (
                  "Выбрано " + chosen + " из " + targets.length
                ) : (
                  <>
                    {total}
                    {drillDown && status === "ready" && " " + countLabel(count)}
                  </>
                )}
              </b>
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
            {progress[0] ? "Загружена только часть зоны. Уже найденные места доступны." : "Не удалось загрузить места. Проверьте подключение к интернету."}{" "}
            <button onClick={() => {
              map.fire("retry-basemap");
              refreshSource.current = true;
              retry((i) => i + 1);
            }}>Повторить</button>
          </>
        )}
        {status === "more" && (
          <>
            Загружена часть зоны. <button onClick={() => retry((i) => i + 1)}>Загрузить ещё</button>
          </>
        )}
        {status === "ready" &&
          (selected.length === 0 ? (
            "Метки появятся внутри оптимальной зоны проживания."
          ) : !active.length ? (
            "В этой зоне нет меток выбранных категорий."
          ) : (
            <>
              На карте {totalLabel}.{" "}
              {hint ??
                (selected.length > 1
                  ? "Цвета кольца показывают категории. Нажмите на число, чтобы приблизить."
                  : "Нажмите на группу, чтобы приблизить, или на значок, чтобы узнать название.")}
            </>
          ))}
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
