import { departureTime, journeyKey, nextServiceDay } from "@shared/journey";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowUpRight,
  LocateFixed,
  Bus,
  Car,
  Footprints,
  Scan,
  ChevronDown,
  ChevronUp,
  CircleHelp,
  Layers,
  MapPin,
  Pencil,
  Plus,
  Search,
  X,
} from "lucide-react";
import { getUserId } from "@/lib/user-id";
import { apiRequest } from "@/lib/queryClient";
import { track, trackOnce } from "@/lib/track";
import { TRANSPORT_CHOICES } from "@/lib/point-types";
import type { GeocodeResult } from "@/lib/map-utils";
import type { CalculateResponse } from "@/lib/geo-types";
import { FeedbackWidget } from "@/components/feedback-widget";
import {
  inZone,
  routeVerdict,
  sameDestination,
  type Area,
  containedPoint,
  distanceLabel,
  examples,
  pointColor,
  previewArea,
  previewMinutes,
  zoneTitle,
  type Point,
  type Journey,
} from "./model";
import { Editor, Limit, SearchBox, useAddress } from "./Controls";
import CityMap from "./CityMap";

import "./pilot.css";

type View =
  | { kind: "start" }
  | { kind: "add"; draft?: Point }
  | { kind: "edit"; point: Point }
  | { kind: "check"; address?: GeocodeResult };
const empty: Point[] = [];
const cities: Record<string, [number, number]> = {
  Москва: [55.746, 37.578],
  Коммунарка: [55.5694, 37.4895],
  Троицк: [55.4852, 37.3055],
};
const coords = (p: Point) => ({ displayName: p.address, latitude: p.latitude, longitude: p.longitude });
const transportIcons: Record<string, typeof Car> = {
  driving: Car,
  public_transport: Bus,
  walking: Footprints,
};
const origin: View = { kind: "start" };

type Capabilities = { routing: boolean; livePilot: boolean };
class Changed extends Error {}
class TooManyRequests extends Error {}

function routingBody(points: Point[]) {
  // Example IDs are always negative, saved points have database-assigned positive IDs.
  return points[0]?.id < 0
    ? {
        examplePoints: points.map(({ address, ...point }) => point),
      }
    : { userId: getUserId() };
}

async function json<T>(url: string, signal: AbortSignal, body?: object): Promise<T> {
  const response = await fetch(
    url,
    body
      ? {
          signal,
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : { signal },
  );
  if (!response.ok) {
    if (response.status === 409) throw new Changed();
    if (response.status === 429) throw new TooManyRequests("Лимит запросов. Попробуйте позже.");
    throw Error("Запрос не выполнен");
  }
  return response.json();
}

function Check({
  address,
  points,
  approx,
  restart,
  area,
  onConflict,
  serviceDay,
}: {
  address: GeocodeResult;
  points: Point[];
  approx: boolean;
  restart: () => void;
  area?: Area;
  onConflict: () => void;
  serviceDay: string;
}) {
  const name = useAddress(address);
  const signature = journeyKey(points);
  const client = useQueryClient();
  const queryKey = ["pilot-check", address, signature, approx, serviceDay];
  const routes = useQuery<Journey[]>({
    queryKey,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      if (approx) return points.map((p) => ({ pointId: p.id, minutes: previewMinutes(p, address) }));
      // Only reuse successful rows while this exact address, day and set of journeys is on screen.
      const previous = client.getQueryData<Journey[]>(queryKey) ?? [];
      const confirmed = previous.filter((r) => r.minutes !== null);
      const pendingIds = points.filter((p) => !confirmed.some((r) => r.pointId === p.id)).map((p) => p.id);
      if (!pendingIds.length) return confirmed;
      const data = await json<{ results: Journey[]; journeyKey: string; serviceDay: string }>(
        "/api/check-address",
        signal,
        {
          ...routingBody(points),
          ...(confirmed.length > 0 && { retryPointIds: pendingIds }),
          lat: address.latitude,
          lng: address.longitude,
          journeyKey: signature,
          serviceDay,
        },
      );
      if (data.journeyKey !== signature || data.serviceDay !== serviceDay) throw new Changed();
      track("address_checked", { places: points.length });
      if (
        data.results.length !== pendingIds.length ||
        pendingIds.some((id) => !data.results.some((r) => r.pointId === id))
      )
        throw new Changed();
      return [...confirmed, ...data.results];
    },
  });
  useEffect(() => {
    if (routes.error instanceof Changed) onConflict();
  }, [routes.error]);
  const inside = area && !approx ? inZone(area.optimalArea, address) : undefined;
  const { rows, known, good, verdict, mismatch } = routeVerdict(points, routes.data, inside);
  function difference(p: Point, minutes: number | null) {
    if (minutes === null) return null;
    const shape = !approx && area?.isochrones.find((item) => item.pointId === p.id)?.geometry;
    const over = minutes > p.travelTimeMinutes;
    const exceeds = "Дольше на " + (minutes - p.travelTimeMinutes) + " мин";
    if (shape && inZone(shape, address) === over) {
      return (
        <small>
          {over ? "Внутри контура · +" + (minutes - p.travelTimeMinutes) + " мин" : "Вне контура · в лимите"}
        </small>
      );
    }
    return over ? <small>{exceeds}</small> : null;
  }
  const title =
    known === 0
      ? "Не удалось проверить адрес"
      : verdict === "over"
        ? "Превышен лимит времени"
        : known < points.length
          ? "Проверена часть маршрутов"
          : "Все маршруты в пределах лимита";
  return (
    <section className="check" data-verdict={routes.isFetching ? "unknown" : verdict}>
      <h2>Проверка адреса</h2>
      <p>{name}</p>
      <div role="status">
        {routes.isFetching && !known ? (
          "Проверяем маршруты…"
        ) : (
          <>
            <h3 className={verdict === "ok" ? "mint" : "warn"}>{title}</h3>
            {known > 0 && (
              <p className="explain">
                В пределах лимита {good} из {known} проверенных
              </p>
            )}
            {known < points.length && (
              <p className="explain">
                {routes.isFetching
                  ? "Повторяем проверку недостающих маршрутов…"
                  : routes.error instanceof TooManyRequests
                    ? routes.error.message
                    : routes.data?.some((r) => r.limited)
                      ? "2ГИС ограничил число запросов. Повторите проверку позже."
                      : "Нет данных по маршрутам — " + (points.length - known)}
              </p>
            )}
            {mismatch && (
              <p className="explain">
                {inside
                  ? "Адрес внутри прогнозной зоны, но маршрут дольше лимита."
                  : "Адрес вне прогнозной зоны, но маршруты укладываются в лимиты."}{" "}
                Граница приблизительная. Для этого адреса ориентируйтесь на время ниже.
              </p>
            )}
            {rows.map(({ p, n }) => (
              <div key={p.id} className="journey">
                <div>
                  <b>{p.name}</b>
                  {!approx && (
                    <small>
                      {p.arrivalHour * 60 < p.travelTimeMinutes ? "Выезд накануне в " : "Выезд в "}
                      {new Date(
                        departureTime(serviceDay, p.arrivalHour, p.travelTimeMinutes * 60),
                      ).toLocaleTimeString("ru-RU", {
                        timeZone: "Europe/Moscow",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </small>
                  )}
                </div>
                <span className={n === null || n > p.travelTimeMinutes ? "warn" : "mint"}>
                  {n === null ? "Нет данных" : n + " из " + p.travelTimeMinutes + " мин"}
                  {difference(p, n)}
                </span>
              </div>
            ))}
          </>
        )}
      </div>
      <small>
        {approx
          ? "Время по прямой без учёта дорог."
          : "Прибытие " + serviceDay.split("-").reverse().join(".") + ", время московское"}
      </small>
      {known < points.length && !routes.isFetching && (
        <button className="primary" onClick={() => routes.refetch()}>
          {known ? "Проверить недостающие маршруты" : "Повторить проверку"}
        </button>
      )}
      <button className={known === points.length ? "primary" : "text"} onClick={restart}>
        Проверить другой адрес
      </button>
      {!approx && !!known && !routes.isFetching && (
        <div className="pilot-feedback">
          <FeedbackWidget context={{ places: points.length, mode: "address" }} />
        </div>
      )}
    </section>
  );
}

export default function Pilot() {
  const userId = getUserId();
  const client = useQueryClient();
  const key = ["pilot-points", userId];
  const saved = useQuery({
    queryKey: key,
    staleTime: 0,
    refetchOnWindowFocus: true,
    retry: false,
    queryFn: ({ signal }) =>
      json<Point[]>("/api/attraction-points?userId=" + encodeURIComponent(userId), signal),
  });
  const config = useQuery({
    queryKey: ["pilot-settings"],
    retry: false,
    queryFn: ({ signal }) => json<Capabilities>("/api/pilot/capabilities", signal),
    refetchInterval: ({ state }) => (state.data?.livePilot && !state.data.routing ? 5000 : false),
  });
  const [demo, setDemo] = useState<Point[] | null>(() =>
    new URLSearchParams(location.search).get("example") === "1" ? examples : null,
  );
  const [expanded, setExpanded] = useState(false);
  function exampleMode(enabled: boolean) {
    const url = new URL(location.href);
    if (enabled) url.searchParams.set("example", "1");
    else url.searchParams.delete("example");
    history.replaceState(history.state, "", url);
    setDemo(enabled ? examples : null);
    setExpanded(false);
    setFocusArea(true);
    setCity("Москва");
    go(origin);
  }
  const [reframe, setReframe] = useState(0);
  const [city, setCity] = useState("Москва");
  const [view, setView] = useState<View>(origin);
  const [picking, setPicking] = useState(false);
  const [tall, setTall] = useState(false);
  const dragStart = useRef<number>();
  const swiped = useRef(false);
  const [folded, setFolded] = useState(false);
  const [focusArea, setFocusArea] = useState(true);
  const channel = useRef<BroadcastChannel>();
  const [day, setDay] = useState(nextServiceDay);
  const [dup, setDup] = useState<Point>();
  const [cityBefore, setCityBefore] = useState<string>();
  const [openGroup, setOpenGroup] = useState<Point[]>([]);
  const [editBase, setEditBase] = useState<Point>();
  const [notice, setNotice] = useState("");
  useEffect(() => {
    const update = () => setDay(nextServiceDay());
    const timer = setInterval(update, 30000);
    window.addEventListener("focus", update);
    const bus =
      typeof BroadcastChannel === "undefined" ? undefined : new BroadcastChannel("fatera-" + userId);
    channel.current = bus;
    if (bus)
      bus.onmessage = () => {
        void client.invalidateQueries({ queryKey: key });
      };
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", update);
      bus?.close();
    };
  }, [userId, client]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reset, setReset] = useState(false);
  const help = useRef<HTMLDialogElement>(null);
  const panel = useRef<HTMLElement>(null);
  const points = demo ?? saved.data ?? empty;
  const missingKey = config.data?.livePilot && !config.data.routing;
  const approx = !config.data?.livePilot && (!!demo || !config.data?.routing);
  const ready = !!(config.data && (demo || saved.data));
  const [retry, setRetry] = useState(0);
  const signature = journeyKey(points);
  const [settled, setSettled] = useState(signature);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(signature), 350);
    return () => clearTimeout(timer);
  }, [signature]);
  function refreshChanged() {
    setDay(nextServiceDay());
    setError("Условия изменились. Сверяем список точек.");
    if (!demo) void saved.refetch();
  }
  useEffect(() => {
    if (ready && !points.length && view.kind === "check") go(origin);
    setOpenGroup([]);
  }, [signature]);
  useEffect(() => {
    if (reset || error || dup)
      panel.current?.querySelector(".confirm,[role=alert]")?.scrollIntoView({ block: "nearest" });
  }, [reset, error, dup]);
  const area = useQuery({
    queryKey: ["pilot-area", signature, approx, retry, day],
    enabled: ready && !missingKey && points.length > 0 && (approx || settled === signature),
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      if (approx) return previewArea(points);
      const data = await json<CalculateResponse>("/api/zones/calculate", signal, {
        ...routingBody(points),
        journeyKey: signature,
        serviceDay: day,
      });
      if (data.mode !== "isochrone") throw Error("Изохроны недоступны");
      if (
        data.journeyKey !== signature ||
        data.serviceDay !== day ||
        data.isochrones.length !== points.length ||
        points.some((p) => !data.isochrones.some((shape) => shape.pointId === p.id))
      )
        throw new Changed();
      track("zone_shown", { mode: data.mode, places: points.length, hasArea: !!data.optimalArea });
      return data;
    },
  });
  useEffect(() => {
    if (area.error instanceof Changed) refreshChanged();
  }, [area.error]);
  useEffect(() => {
    trackOnce("open");
  }, []);
  useEffect(() => {
    if (!folded) panel.current?.scrollTo(0, 0);
  }, [view, folded]);
  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape" && picking) {
        cancelPicking();
      }
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [picking, cityBefore, view]);
  function cancelPicking() {
    if (cityBefore) setCity(cityBefore);
    setCityBefore(undefined);
    go(view);
  }
  function edit(point: Point) {
    setEditBase(point);
    go({ kind: "edit", point });
  }
  function go(next: View, choose = false) {
    if (busy) return;
    setError("");
    setDup(undefined);
    setOpenGroup([]);
    setNotice("");
    if (!choose) setCityBefore(undefined);
    setTall(false);
    setView(next);
    setPicking(choose);
    setFolded(false);
    setReset(false);
  }
  function choose(p: GeocodeResult) {
    if (!ready || busy) return;
    if (view.kind === "edit") {
      setFolded(false);
      setNotice("Для смены адреса нажмите на него в форме.");
      return;
    }
    if (view.kind === "check" || (view.kind === "start" && points.length > 0 && !picking))
      return go({ kind: "check", address: p });
    const draft = view.kind === "add" ? view.draft : undefined;
    if (!draft) setEditBase(undefined);
    go({
      kind: "edit",
      point: {
        id: 0,
        type: "work",
        name: "Работа",
        arrivalHour: 9,
        transport: "public_transport",
        travelTimeMinutes: 30,
        ...draft,
        address: p.displayName,
        latitude: p.latitude,
        longitude: p.longitude,
      },
    });
  }
  async function change(action: "save" | "delete" | "reset", point?: Point) {
    if (busy) return;
    if (action === "save" && !point?.id && points.length >= 20) {
      setError("Добавлено 20 точек. Удалите одну, чтобы добавить новую.");
      return;
    }
    if (action === "save" && point) {
      const duplicate = points.find((p) => sameDestination(point, p));
      if (duplicate) {
        setDup(duplicate);
        setError("Такая точка уже есть в списке.");
        return;
      }
    }
    setBusy(true);
    setError("");
    try {
      const path = "/api/attraction-points";
      let next: Point[] = [];
      if (!demo) await client.cancelQueries({ queryKey: key });
      if (action === "reset") {
        if (!demo) await apiRequest("POST", "/api/reset", { userId });
      } else if (point && action === "delete") {
        if (!demo)
          await apiRequest("DELETE", path + "/" + point.id + "?userId=" + encodeURIComponent(userId));
        next = points.filter((p) => p.id !== point.id);
      } else if (point) {
        const { id, ...rest } = point;
        const fields = [
          "name",
          "type",
          "address",
          "latitude",
          "longitude",
          "arrivalHour",
          "travelTimeMinutes",
          "transport",
        ] as const;
        const base = view.kind === "edit" ? editBase : points.find((p) => p.id === id);
        const changed = fields.filter((k) => base?.[k] !== point[k]);
        const payload =
          id && base
            ? {
                ...Object.fromEntries(changed.map((k) => [k, point[k]])),
                previous: Object.fromEntries(changed.map((k) => [k, base[k]])),
                userId,
              }
            : { ...rest, userId };
        const result: Point = demo
          ? { ...rest, id: id || Math.min(0, ...points.map((p) => p.id)) - 1 }
          : await (await apiRequest(id ? "PATCH" : "POST", path + (id ? "/" + id : ""), payload)).json();
        next = id ? points.map((p) => (p.id === id ? result : p)) : [...points, result];
        if (!demo && !id) track("place_added", { places: next.length });
      } else return;
      if (demo) {
        if (next.length) setDemo(next);
        else exampleMode(false);
      } else {
        client.setQueryData(key, next);
        channel.current?.postMessage("refresh");
        await client.invalidateQueries({ queryKey: key });
      }
      if (next.length > 4 && !point?.id) setExpanded(true);
      go(origin);
    } catch (reason) {
      if (reason instanceof Error && /^(404|409):/.test(reason.message)) {
        go(origin);
        await saved.refetch();
        setError("В другой вкладке изменили или удалили точку. Список обновлён. Повторите правку.");
        return;
      }
      setError("Не удалось сохранить изменения. Проверьте соединение и повторите попытку.");
    } finally {
      setBusy(false);
    }
  }
  const editing = view.kind === "edit" ? view.point : undefined;
  const checking = view.kind === "check";
  const selected = editing ? coords(editing) : checking ? view.address : undefined;
  const result = area.data;
  const canCompare = points.length > 1 && !!result?.optimalArea;
  const showContours = points.length > 1 && (!canCompare || !focusArea);
  const limiting = approx && canCompare ? containedPoint(points) : undefined;
  useEffect(() => setFocusArea(true), [points.length]);
  const status = missingKey
    ? "Нужен ключ 2ГИС"
    : area.isError
      ? area.error instanceof TooManyRequests
        ? area.error.message
        : "Не удалось рассчитать зону"
      : !result
        ? "Рассчитываем зону…"
        : !result.optimalArea
          ? "Подходящей зоны пока нет"
          : zoneTitle;
  const placing = () => go(view, true);
  const initial = view.kind === "start" && !points.length;
  const collapsed = folded || picking;
  const intro = (
    <>
      <div className="skyline" aria-hidden="true" />
      <h1>
        Где вам будет
        <br />
        <span>удобно жить?</span>
      </h1>
      <p>Отметьте важные для вас места и задайте время в пути. Мы покажем оптимальную зону проживания.</p>
      <SearchBox city={city} label="Адрес первой точки притяжения" onSelect={choose} onMap={placing} />
      <button className="text example" onClick={() => exampleMode(true)}>
        Посмотреть пример <ArrowUpRight size={17} />
      </button>
    </>
  );
  const list = (
    <>
      <div className="list-heading">
        <h1>Точки притяжения</h1>
        <button
          className="quick-add"
          aria-label="Добавить точку притяжения"
          onClick={() => go({ kind: "add" })}
        >
          <Plus size={19} />
          Добавить
        </button>
      </div>
      {(expanded ? points : points.slice(0, 4)).map((p, i) => {
        const Transport = transportIcons[p.transport] || Bus;
        return (
          <section className="point-row" key={p.id}>
            <button className="edit-point" onClick={() => edit(p)} aria-label={"Изменить точку " + p.name}>
              <b style={{ background: pointColor(i) }}>{i + 1}</b>
              <span>
                <strong>{p.name}</strong>
                <span className="address" title={p.address}>
                  {p.address}
                </span>
              </span>
              <Pencil size={16} />
            </button>
            <div className="conditions">
              <div
                className="transport"
                title={approx ? "Радиус по прямой — " + distanceLabel(p) : undefined}
              >
                <Transport size={17} />
                <select
                  aria-label={"Как вы хотите добираться до точки «" + p.name + "»"}
                  value={p.transport}
                  disabled={busy}
                  onChange={(e) => change("save", { ...p, transport: e.target.value })}
                >
                  {TRANSPORT_CHOICES.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </select>
                <ChevronDown size={14} />
              </div>
              {!approx && <span className="arrival-time">к {String(p.arrivalHour).padStart(2, "0")}:00</span>}
              <Limit
                disabled={busy}
                minutes={p.travelTimeMinutes}
                name={p.name}
                onChange={(n) => change("save", { ...p, travelTimeMinutes: n })}
              />
            </div>
          </section>
        );
      })}
      {points.length > 4 && (
        <button className="text" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "Свернуть список" : "Показать ещё " + (points.length - 4)}
        </button>
      )}
      {limiting && (
        <p className="explain">
          Зона «{limiting.name}» целиком входит в {points.length === 2 ? "другую зону" : "остальные зоны"}.
        </p>
      )}
      {!approx && !result?.districts?.length && (result?.optimalArea?.coordinates.length ?? 0) > 1 && (
        <p className="explain">Зона состоит из нескольких участков. Посмотрите их на карте.</p>
      )}
      {!!result?.districts?.length && (
        <p className="explain">
          Районы основного участка (список может быть неполным) — {result.districts.join(", ")}
        </p>
      )}

      <button className="primary add-point" onClick={() => go({ kind: "add" })}>
        <Plus size={19} />
        Добавить точку притяжения
      </button>
      <button className="text" disabled={missingKey} onClick={() => go({ kind: "check" })}>
        <Search size={17} />
        Проверить адрес
      </button>
      {!demo &&
        (reset ? (
          <div className="confirm">
            <p>Удалить все точки притяжения?</p>
            <button onClick={() => setReset(false)}>Оставить</button>
            <button className="danger" disabled={busy} onClick={() => change("reset")}>
              Удалить все
            </button>
          </div>
        ) : (
          <button className="text subdued" onClick={() => setReset(true)}>
            Начать заново
          </button>
        ))}
    </>
  );
  return (
    <div className={"pilot" + (collapsed ? " collapsed" : "")}>
      <header>
        <div className="brand">
          <svg width="37" height="36" viewBox="0 0 40 36" aria-hidden>
            <path
              fill="#42f7bb"
              fillRule="evenodd"
              d="M1 10 20 1l19 9v24l-19-9L1 34Zm12 2v10l7-3 7 3V12l-7-3z"
            />
            <path fill="#0bcf9c" d="M1 10l19-9v8l-7 3v10l7-3v6L1 34Z" />
          </svg>
          Fatera
        </div>
        <div className="cities">
          <select
            disabled={view.kind === "edit" || (view.kind === "check" && !!view.address)}
            aria-label="Перейти на карте"
            value={city}
            onChange={(e) => {
              if (!initial) {
                setCityBefore(cityBefore ?? city);
                go(view, true);
              }
              setCity(e.target.value);
            }}
          >
            {Object.keys(cities).map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
          <ChevronDown size={16} />
        </div>
        <div className="header-actions">
          {demo && (
            <button className="leave" onClick={() => exampleMode(false)}>
              Выйти из примера <X size={16} />
            </button>
          )}
          <button aria-label="Как это работает" className="help" onClick={() => help.current?.showModal()}>
            <CircleHelp size={20} />
            <span>Как это работает</span>
          </button>
        </div>
      </header>
      <CityMap
        reframe={reframe}
        points={points}
        area={result}
        checking={checking}
        selected={selected}
        center={cities[city]}
        picking={picking}
        preview={approx}
        showContours={showContours}
        collapsed={collapsed}
        onPick={choose}
        editing={!!editing || view.kind === "add"}
        cityJump={!!cityBefore}
        onGroup={setOpenGroup}
        onEdit={(point) => {
          if (checking) choose(coords(point));
          else if (editing || view.kind === "add") {
            setFolded(false);
            setNotice("Вернитесь к списку, чтобы изменить другую точку.");
          } else edit(point);
        }}
      >
        {!picking && (
          <button
            className="recenter"
            aria-label="Вернуть карту в исходное положение"
            title="Вернуть карту в исходное положение"
            onClick={() => setReframe((n) => n + 1)}
          >
            <LocateFixed size={21} />
          </button>
        )}
        {picking ? (
          <div className="map-prompt">
            Выберите точку на карте<button onClick={cancelPicking}>Отмена</button>
          </div>
        ) : (
          <>
            {view.kind === "start" && (missingKey || (ready && !!points.length)) && (
              <div className="map-status" role="status">
                <div>
                  {result?.optimalArea && <i />}
                  {status}
                </div>
                {result && !result.optimalArea && (
                  <span className="advice">Увеличьте лимит одной из точек на 5–10 минут</span>
                )}
                {missingKey && <span>Сохраните DGIS_API_KEY в .env.local</span>}
                {approx && <span>Оценка по прямой без учёта дорог</span>}
                {!approx && result && <span>Прогноз 2ГИС на {day.split("-").reverse().join(".")}</span>}
                {result?.optimalArea && !approx && <span>Проверьте адрес нажатием на карту</span>}
                {area.isError && (
                  <button className="retry-zone" onClick={() => setRetry((r) => r + 1)}>
                    Повторить расчёт
                  </button>
                )}
              </div>
            )}
            {view.kind === "start" && canCompare && (
              <button className="focus-area" aria-pressed={focusArea} onClick={() => setFocusArea((v) => !v)}>
                {showContours ? <Scan size={18} /> : <Layers size={18} />}
                {showContours ? "Приблизить зону" : "Показать все зоны"}
              </button>
            )}
            {folded && (
              <button className="show-panel" onClick={() => setFolded(false)}>
                <ChevronUp size={18} />
                Открыть панель
              </button>
            )}
          </>
        )}
      </CityMap>
      {!!openGroup.length && (
        <div role="dialog" aria-label="Точки по этому адресу" className="point-group">
          <h3>Точки по этому адресу</h3>
          {openGroup.map((p) => (
            <button className="text" key={p.id} onClick={() => edit(p)}>
              {points.indexOf(p) + 1}. {p.name}
            </button>
          ))}
          <button className="text subdued" onClick={() => setOpenGroup([])}>
            Закрыть
          </button>
        </div>
      )}
      <aside data-tall={tall} hidden={collapsed} ref={panel} className={initial ? "first" : ""}>
        <button
          className="fold"
          aria-label="Свернуть панель"
          onPointerDown={(e) => {
            swiped.current = false;
            if (!window.matchMedia("(max-width: 860px)").matches) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            dragStart.current = e.clientY;
          }}
          onPointerCancel={() => {
            dragStart.current = undefined;
          }}
          onPointerUp={(e) => {
            if (dragStart.current === undefined) return;
            const distance = e.clientY - dragStart.current;
            dragStart.current = undefined;
            if (Math.abs(distance) < 28) return;
            swiped.current = true;
            if (distance > 0 && !tall) setFolded(true);
            setTall(distance < 0);
          }}
          onClick={(e) => {
            if (!swiped.current || e.detail === 0) {
              setTall(false);
              setFolded(true);
            }
          }}
        >
          <ChevronDown size={17} />
        </button>
        <div className="inner" key={view.kind + (initial ? "-first" : "")}>
          {!ready ? (
            saved.isError || config.isError ? (
              <button
                className="outline"
                onClick={() => {
                  saved.refetch();
                  config.refetch();
                }}
              >
                Повторить загрузку
              </button>
            ) : (
              <div className="loading" role="status" aria-label="Загружаем точки">
                <i />
                <i />
                <i />
              </div>
            )
          ) : (
            <>
              {view.kind !== "start" && (
                <button
                  className="back"
                  onClick={() =>
                    go(view.kind === "add" && view.draft ? { kind: "edit", point: view.draft } : origin)
                  }
                >
                  <ArrowLeft size={17} />
                  Назад
                </button>
              )}
              {view.kind === "start" ? (
                initial ? (
                  intro
                ) : (
                  list
                )
              ) : view.kind === "edit" ? (
                <Editor
                  key={[view.point.id, view.point.latitude, view.point.longitude].join("/")}
                  point={view.point}
                  busy={busy}
                  approx={approx}
                  save={(p) => change("save", p)}
                  remove={() => change("delete", view.point)}
                  changeAddress={(draft) => go({ kind: "add", draft })}
                />
              ) : view.kind === "check" && view.address ? (
                <Check
                  address={view.address}
                  serviceDay={day}
                  area={result}
                  onConflict={refreshChanged}
                  points={points}
                  approx={approx}
                  restart={() => go({ kind: "check" })}
                />
              ) : (
                <>
                  <h2>
                    {checking
                      ? "Проверить адрес"
                      : view.kind === "add" && view.draft
                        ? "Изменить адрес"
                        : "Добавить точку притяжения"}
                  </h2>

                  <SearchBox
                    city={city}
                    label={checking ? "Адрес жилья" : "Адрес точки притяжения"}
                    onSelect={choose}
                    onMap={placing}
                  />
                </>
              )}
            </>
          )}
          {notice && (
            <p className="explain" role="status">
              {notice}
            </p>
          )}
          {dup && (
            <button className="text" onClick={() => edit(dup)}>
              Открыть существующую точку
            </button>
          )}
          {error && (
            <p className="warn" role="alert">
              {error}
            </p>
          )}
        </div>
      </aside>
      <dialog
        ref={help}
        aria-label="Как это работает"
        onClick={(e) => {
          if (e.target === help.current) help.current.close();
        }}
      >
        <div>
          <button className="close" aria-label="Закрыть" onClick={() => help.current?.close()}>
            <X />
          </button>
          <h2>Как это работает</h2>
          <h3>1. Укажите точки притяжения</h3>
          <p>
            Выберите адрес работы, учёбы или другого важного места. Укажите транспорт и время на дорогу от
            дома.
          </p>
          <h3>2. Посмотрите, где искать жильё</h3>
          <p>
            Зелёная область — прогноз доступности всех точек. В режиме «Показать все зоны» цвет контура
            совпадает с номером точки.
          </p>
          <h3>3. Проверьте адрес</h3>
          <p>Нажмите на карту. Даже внутри зоны маршрут от конкретного дома может занять больше времени.</p>
          <p>
            {approx
              ? "Сейчас работает модель по прямой. Пешком — 4,5 км/ч, транспорт — 14,4 км/ч, машина — 21 км/ч. Реальный путь зависит от дорог, пробок и расписаний."
              : "2ГИС рассчитывает прогноз и маршруты на следующий будний день. Из времени прибытия вычитаем ваш лимит на дорогу. Все часы указаны по Москве."}
          </p>
          <button className="primary" onClick={() => help.current?.close()}>
            Понятно
          </button>
        </div>
      </dialog>
    </div>
  );
}
