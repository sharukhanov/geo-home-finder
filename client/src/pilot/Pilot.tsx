import { journeyKey, nextServiceDay } from "@shared/journey";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Trees,
  ChevronRight,
  ArrowLeft,
  ArrowUpRight,
  RotateCcw,
  Bus,
  Car,
  Footprints,
  ChevronDown,
  ChevronUp,
  CircleHelp,
  Pencil,
  Plus,
  X,
} from "lucide-react";
import { getUserId } from "@/lib/user-id";
import { apiRequest } from "@/lib/queryClient";
import { measure, measured } from "./metrics";
import { actions } from "@shared/metrics";
import { TRANSPORT_CHOICES } from "@/lib/point-types";
import type { GeocodeResult } from "@/lib/map-utils";
import type { CalculateResponse } from "@/lib/geo-types";
import Amenities from "./Amenities";
import Guide from "./Guide";
import {
  sameDestination,
  containedPoint,
  distanceLabel,
  examples,
  pointColor,
  previewArea,
  zoneTitle,
  type Point,
} from "./model";
import { Editor, Limit, SearchBox } from "./Controls";
import CityMap from "./CityMap";

import "./pilot.css";

type View = { kind: "start" } | { kind: "add"; draft?: Point } | { kind: "edit"; point: Point };
const empty: Point[] = [];

const coords = (p: Point) => ({ displayName: p.address, latitude: p.latitude, longitude: p.longitude });
const transportIcons: Record<string, typeof Car> = {
  driving: Car,
  public_transport: Bus,
  walking: Footprints,
};
const origin: View = { kind: "start" };

type Capabilities = { publicMode?: boolean; routing: boolean; livePilot: boolean };
class Changed extends Error {}
class TooManyRequests extends Error {}

function routingBody(points: Point[]) {
  // Example IDs are always negative, saved points have database-assigned positive IDs.
  return points[0]?.id < 0
    ? {
        examplePoints: points.map(({ address, ...point }) => point),
      }
    : {};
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

export default function Pilot() {
  const userId = getUserId();
  const client = useQueryClient();
  const key = ["pilot-points", userId];
  const saved = useQuery({
    queryKey: key,
    staleTime: 0,
    refetchOnWindowFocus: true,
    retry: false,
    queryFn: ({ signal }) => json<Point[]>("/api/attraction-points", signal),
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
  const [cityMap, setMap] = useState<import("leaflet").Map>();
  const [explore, setExplore] = useState<string | undefined>();
  const restoreFilters = useRef(new URLSearchParams(location.search).has("poi"));
  const [expanded, setExpanded] = useState(false);
  function exampleMode(enabled: boolean) {
    const url = new URL(location.href);
    if (enabled) url.searchParams.set("example", "1");
    else url.searchParams.delete("example");
    history.replaceState(history.state, "", url);
    setDemo(enabled ? examples : null);
    setExpanded(false);
    setFocusArea(true);
    go(origin);
  }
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
  const [openGroup, setOpenGroup] = useState<Point[]>([]);
  const [editBase, setEditBase] = useState<Point>();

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
  const missingKey =
    !!config.data && !config.data.routing && (config.data.livePilot || (config.data.publicMode && !demo));
  const approx = !missingKey && !config.data?.livePilot && (!!demo || !config.data?.routing);
  const ready = !!(config.data && (demo || saved.data));
  const [retry, setRetry] = useState(0);
  const signature = journeyKey(points);
  useEffect(() => {
    if (!ready || !restoreFilters.current) return;
    restoreFilters.current = false;
    if (points.length) setExplore(signature);
  }, [ready, signature, points.length]);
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

      return data;
    },
  });
  useEffect(() => {
    if (area.error instanceof Changed) refreshChanged();
  }, [area.error]);
  useEffect(() => {
    measure("open");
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
  }, [picking, view]);
  function cancelPicking() {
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

    setTall(false);
    setExplore(undefined);
    setView(next);
    setPicking(choose);
    setFolded(false);
    setReset(false);
  }
  function choose(p: GeocodeResult) {
    if (!ready || busy) return;
    if (view.kind === "edit") {
      setError("");
      setDup(undefined);
      setFolded(false);
      setView({
        kind: "edit",
        point: { ...view.point, latitude: p.latitude, longitude: p.longitude, address: p.displayName },
      });
      return;
    }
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
        if (!demo) await apiRequest("POST", "/api/reset", {});
      } else if (point && action === "delete") {
        if (!demo) await apiRequest("DELETE", path + "/" + point.id);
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
              }
            : rest;
        const result: Point = demo
          ? { ...rest, id: id || Math.min(0, ...points.map((p) => p.id)) - 1 }
          : await (await apiRequest(id ? "PATCH" : "POST", path + (id ? "/" + id : ""), payload)).json();
        next = id ? points.map((p) => (p.id === id ? result : p)) : [...points, result];
        if (!demo && !id) measure("place_added");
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
  const selected = editing ? coords(editing) : undefined;
  const result = area.data;
  useEffect(() => {
    if (approx || !points.length) return;
    if (result) {
      if (demo) measure("demo_zone");
      else measure(result.optimalArea ? "zone_shown" : "zone_empty");
    } else if (area.isError && !demo) measure("zone_error");
  }, [result, area.isError, approx, demo, points.length]);
  const browsing = !!(
    explore === signature &&
    cityMap &&
    result?.optimalArea &&
    view.kind === "start" &&
    !picking
  );
  useEffect(() => {
    if (!browsing) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !help.current?.open) setExplore(undefined);
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [browsing]);
  const canCompare = points.length > 1 && !!result?.optimalArea;
  const showContours = points.length > 1 && (!canCompare || !focusArea);
  const limiting = approx && canCompare ? containedPoint(points) : undefined;
  useEffect(() => setFocusArea(true), [points.length]);
  const canExtend = points.some((p) => p.travelTimeMinutes < 60);
  const status = missingKey
    ? "Расчёт временно недоступен"
    : area.isError
      ? area.error instanceof TooManyRequests
        ? area.error.message
        : "Не удалось рассчитать зону"
      : !result
        ? "Рассчитываем зону…"
        : !result.optimalArea
          ? points.length > 1
            ? "Зоны не пересекаются"
            : "Не удалось найти подходящую зону"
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
      <SearchBox
        label="Адрес первой точки притяжения"
        onSelect={(point) => {
          if (!demo) measure("point_search");
          choose(point);
        }}
        onMap={placing}
      />
      <button {...measured("example")} className="text example" onClick={() => exampleMode(true)}>
        Посмотреть пример <ArrowUpRight size={17} />
      </button>
    </>
  );
  const list = (
    <>
      <div className="list-heading">
        <h1>Точки притяжения</h1>
        <button
          {...measured("add")}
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
            <button
              {...measured("edit")}
              className="edit-point"
              onClick={() => edit(p)}
              aria-label={"Изменить точку " + p.name}
            >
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

      <button {...measured("add")} className="primary add-point" onClick={() => go({ kind: "add" })}>
        <Plus size={19} />
        Добавить точку притяжения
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
          <button {...measured("reset")} className="restart" onClick={() => setReset(true)}>
            <RotateCcw size={17} />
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

        <div className="header-actions">
          {demo && (
            <button {...measured("leave_example")} className="leave" onClick={() => exampleMode(false)}>
              Выйти из примера <X size={16} />
            </button>
          )}
          <button
            aria-label="Как это работает"
            {...measured("help")}
            className="help"
            onClick={() => {
              help.current?.showModal();
              help.current?.querySelector<HTMLElement>(".guide-top")?.focus({ preventScroll: true });
            }}
          >
            <CircleHelp size={20} />
            <span>Как это работает</span>
          </button>
        </div>
      </header>
      <CityMap
        onReady={setMap}
        browsing={browsing}
        points={points}
        area={editing?.id ? undefined : result}
        editingId={editing?.id}
        selected={selected}
        picking={picking}
        preview={approx}
        showContours={!browsing && showContours}
        collapsed={collapsed}
        onPick={(point) => {
          if (!demo) measure("point_map");
          choose(point);
        }}
        editing={!!editing || view.kind === "add"}
        onGroup={setOpenGroup}
        onEdit={edit}
      >
        {picking ? (
          <div className="map-prompt">
            Выберите точку на карте<button onClick={cancelPicking}>Отмена</button>
          </div>
        ) : (
          <>
            {!browsing && view.kind === "start" && (missingKey || (ready && !!points.length)) && (
              <div className="map-status" role="status">
                <div>
                  {result?.optimalArea && <i />}
                  {status}
                </div>
                {result && !result.optimalArea && (
                  <span className="advice">
                    {points.length > 1 && "Пока нет места, откуда вы успеете ко всем точкам. "}
                    {canExtend
                      ? "Сдвиньте ползунок вправо на 5–10 минут или смените транспорт."
                      : points.length > 1
                        ? "Смените транспорт или удалите одну из точек."
                        : "Смените транспорт или уточните адрес."}
                  </span>
                )}
                {result?.optimalArea && !showContours && (
                  <span>
                    {points.length === 1
                      ? `По прогнозу, из зелёной зоны вы доберётесь до точки за ${points[0].travelTimeMinutes} мин или быстрее.`
                      : "По прогнозу, из зелёной зоны вы успеете ко всем точкам за выбранное время."}
                  </span>
                )}
                {result && showContours && (
                  <section className="zone-key" aria-label="Что означают цвета на карте">
                    <p>
                      Пунктир — зона для точки того же цвета.
                      {result.optimalArea && " Зелёная — для всех точек."}
                    </p>
                    <ul aria-label="Время в пути до каждой точки">
                      {points.map((point, index) => (
                        <li key={point.id}>
                          <b style={{ background: pointColor(index) }}>{index + 1}</b>
                          <strong title={point.name}>{point.name}</strong>
                          <em aria-hidden="true" style={{ borderColor: pointColor(index) }} />
                          до {point.travelTimeMinutes} мин
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
                {approx ? (
                  <span>По прямой, без учёта дорог</span>
                ) : (
                  result && <span>Прогноз на {day.split("-").reverse().join(".")} · время по Москве</span>
                )}
                {result?.optimalArea && cityMap && (
                  <button
                    {...measured("amenities")}
                    className="poi-launch"
                    onClick={() => {
                      setFocusArea(true);
                      setTall(false);
                      setFolded(false);
                      setReset(false);
                      setOpenGroup([]);
                      setExplore(signature);
                      panel.current?.scrollTo(0, 0);
                    }}
                  >
                    <Trees size={20} />
                    Что есть в этой зоне?
                    <ChevronRight size={17} />
                  </button>
                )}
                {area.isError && (
                  <button className="retry-zone" onClick={() => setRetry((r) => r + 1)}>
                    Повторить расчёт
                  </button>
                )}
              </div>
            )}
            {!browsing && view.kind === "start" && canCompare && (
              <button
                {...measured("zones")}
                className="focus-area"
                aria-expanded={showContours}
                onClick={() => {
                  setTall(false);
                  setFocusArea((v) => !v);
                }}
              >
                {showContours ? (
                  <X size={18} aria-hidden />
                ) : (
                  <svg width="26" height="20" viewBox="0 0 26 20" fill="none" strokeWidth="1.6" aria-hidden>
                    <circle cx="9" cy="10" r="8" stroke={pointColor(0)} />
                    <circle cx="17" cy="10" r="8" stroke={pointColor(1)} />
                    <path d="M13 3.07a8 8 0 0 1 0 13.86 8 8 0 0 1 0-13.86" fill="currentColor" />
                  </svg>
                )}
                {showContours ? "Скрыть границы" : actions.zones}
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
      <aside
        data-tall={tall}
        hidden={collapsed}
        ref={panel}
        className={browsing ? "poi-panel" : initial ? "first" : ""}
      >
        {browsing && cityMap && result?.optimalArea ? (
          <Amenities
            key={signature}
            area={result.optimalArea}
            map={cityMap}
            close={() => setExplore(undefined)}
          />
        ) : (
          <>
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
                      aria-label="Назад"
                      onClick={() =>
                        go(view.kind === "add" && view.draft ? { kind: "edit", point: view.draft } : origin)
                      }
                    >
                      <ArrowLeft size={17} />
                      Назад
                    </button>
                  )}
                  {view.kind === "start" ? (
                    <>
                      {initial ? intro : list}
                      <a
                        {...measured("contact")}
                        className="contact-link"
                        href="https://t.me/sharukhanov"
                        target="_blank"
                        rel="noreferrer"
                      >
                        Telegram для связи <span>@sharukhanov</span>
                      </a>
                    </>
                  ) : view.kind === "edit" ? (
                    <Editor
                      key={view.point.id}
                      point={view.point}
                      busy={busy}
                      approx={approx}
                      save={(p) => change("save", p)}
                      remove={() => change("delete", view.point)}
                      changeAddress={(draft) => go({ kind: "add", draft })}
                    />
                  ) : (
                    <>
                      <h2>
                        {view.kind === "add" && view.draft ? "Изменить адрес" : "Добавить точку притяжения"}
                      </h2>

                      <SearchBox
                        label="Адрес точки притяжения"
                        onSelect={(point) => {
                          if (!demo) measure("point_search");
                          choose(point);
                        }}
                        onMap={placing}
                      />
                    </>
                  )}
                </>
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
          </>
        )}
      </aside>
      <Guide dialog={help} approx={approx} />
    </div>
  );
}
