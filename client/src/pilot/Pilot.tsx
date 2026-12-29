import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  BadgeCheck,
  ChevronDown,
  ChevronUp,
  CircleHelp,
  CirclePlay,
  House,
  Layers,
  MapPin,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import { getUserId } from "@/lib/user-id";
import { apiRequest } from "@/lib/queryClient";
import { track, trackOnce } from "@/lib/track";
import { TRANSPORT_LABELS } from "@/lib/point-types";
import type { GeocodeResult } from "@/lib/map-utils";
import type { CalculateResponse } from "@/lib/geo-types";
import { FeedbackWidget } from "@/components/feedback-widget";
import {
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
import { Skyline } from "./Skyline";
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
const origin: View = { kind: "start" };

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
  if (!response.ok) throw Error();
  return response.json();
}

function Check({
  address,
  points,
  approx,
  restart,
}: {
  address: GeocodeResult;
  points: Point[];
  approx: boolean;
  restart: () => void;
}) {
  const name = useAddress(address);
  const routes = useQuery({
    queryKey: ["pilot-check", address, points, approx],
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      if (approx) return points.map((p) => ({ pointId: p.id, minutes: previewMinutes(p, address) }));
      const data = await json<{ results: Journey[] }>("/api/check-address", signal, {
        userId: getUserId(),
        lat: address.latitude,
        lng: address.longitude,
      });
      track("address_checked", { places: points.length });
      return data.results;
    },
  });
  const rows = points.map((p) => ({ p, n: routes.data?.find((r) => r.pointId === p.id)?.minutes ?? null }));
  const good = rows.filter(({ p, n }) => n !== null && n <= p.travelTimeMinutes).length;
  return (
    <section className="check">
      <h2>Проверка адреса</h2>
      <p>{name}</p>
      <div role="status">
        {routes.isPending ? (
          "Считаем…"
        ) : routes.isError ? (
          "Маршруты недоступны"
        ) : (
          <>
            <h3>
              {approx ? "По прямой" : "В пределах лимита"} · {good} из {points.length}
            </h3>
            {rows.map(({ p, n }) => (
              <div key={p.id} className="journey">
                <b>{p.name}</b>
                <span className={n === null || n > p.travelTimeMinutes ? "warn" : "mint"}>
                  {n === null
                    ? "Нет данных"
                    : (n <= p.travelTimeMinutes ? "✓ " : "+ " + (n - p.travelTimeMinutes) + " мин · ") +
                      n +
                      " из " +
                      p.travelTimeMinutes +
                      " мин"}
                </span>
              </div>
            ))}
          </>
        )}
      </div>
      <small>
        {approx
          ? "Условная оценка без учёта дорог. Реальный путь может быть дольше."
          : "Оценка маршрутов без привязки к выбранному часу."}
      </small>
      <button className="primary" onClick={restart}>
        Проверить другой адрес
      </button>
      {!approx && routes.data && <FeedbackWidget context={{ places: points.length, mode: "address" }} />}
    </section>
  );
}

export default function Pilot() {
  const userId = getUserId();
  const client = useQueryClient();
  const key = ["pilot-points", userId];
  const saved = useQuery({
    queryKey: key,
    retry: false,
    queryFn: ({ signal }) =>
      json<Point[]>("/api/attraction-points?userId=" + encodeURIComponent(userId), signal),
  });
  const config = useQuery({
    queryKey: ["pilot-settings"],
    retry: false,
    queryFn: ({ signal }) => json<{ routing: boolean }>("/api/pilot/capabilities", signal),
  });
  const [demo, setDemo] = useState<Point[] | null>(null);
  const [city, setCity] = useState("Москва");
  const [view, setView] = useState<View>(origin);
  const [picking, setPicking] = useState(false);
  const [folded, setFolded] = useState(false);
  const [focusArea, setFocusArea] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reset, setReset] = useState(false);
  const help = useRef<HTMLDialogElement>(null);
  const panel = useRef<HTMLElement>(null);
  const points = demo ?? saved.data ?? empty;
  const approx = !!demo || !config.data?.routing;
  const ready = !!demo || !!(saved.data && config.data);
  const [retry, setRetry] = useState(0);
  const area = useQuery({
    queryKey: ["pilot-area", points, approx, retry],
    enabled: ready && points.length > 0,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      if (approx) return previewArea(points);
      const data = await json<CalculateResponse>("/api/zones/calculate", signal, { userId });
      if (data.mode !== "isochrone") throw Error();
      track("zone_shown", { mode: data.mode, places: points.length, hasArea: !!data.optimalArea });
      return data;
    },
  });
  useEffect(() => {
    trackOnce("open");
  }, []);
  useEffect(() => {
    if (!folded) panel.current?.scrollTo(0, 0);
  }, [view, folded]);
  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape" && picking) {
        setPicking(false);
        setFolded(false);
      }
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [picking]);
  function go(next: View, choose = false) {
    if (busy) return;
    setError("");
    setView(next);
    setPicking(choose);
    setFolded(false);
    setReset(false);
  }
  function choose(p: GeocodeResult) {
    if (!ready || busy) return;
    if (view.kind === "check") return go({ kind: "check", address: p });
    const draft = view.kind === "add" ? view.draft : view.kind === "edit" ? view.point : undefined;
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
    setBusy(true);
    setError("");
    try {
      const path = "/api/attraction-points";
      let next: Point[] = [];
      if (action === "reset") {
        if (!demo) await apiRequest("POST", "/api/reset", { userId });
      } else if (point && action === "delete") {
        if (!demo)
          await apiRequest("DELETE", path + "/" + point.id + "?userId=" + encodeURIComponent(userId));
        next = points.filter((p) => p.id !== point.id);
      } else if (point) {
        const { id, ...rest } = point;
        const result: Point = demo
          ? { ...rest, id: id || Math.min(0, ...points.map((p) => p.id)) - 1 }
          : await (
              await apiRequest(id ? "PATCH" : "POST", path + (id ? "/" + id : ""), { ...rest, userId })
            ).json();
        next = id ? points.map((p) => (p.id === id ? result : p)) : [...points, result];
        if (!demo && !id) track("place_added", { places: next.length });
      } else return;
      if (demo) setDemo(next.length ? next : null);
      else client.setQueryData(key, next);
      go(origin);
    } catch {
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
  const other = limiting && points.length === 2 ? points.find((p) => p.id !== limiting.id) : undefined;
  useEffect(() => setFocusArea(false), [points.length]);
  const status = area.isError
    ? "Расчёт недоступен"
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
      <Skyline />
      <h1>{zoneTitle}</h1>
      <p>
        Укажите, куда вы регулярно ездите или ходите и сколько времени готовы тратить на дорогу. Мы покажем,
        где искать жильё.
      </p>
      <SearchBox label="Адрес первой точки притяжения" onSelect={choose} onMap={placing} />
      <button
        className="text example"
        onClick={() => {
          setCity("Москва");
          setDemo(examples);
          go(origin);
        }}
      >
        <CirclePlay />
        Посмотреть пример
      </button>
    </>
  );
  const list = (
    <>
      {demo && (
        <div className="demo">
          <span>Пример</span>
          <button
            onClick={() => {
              setDemo(null);
              go(origin);
            }}
          >
            Выйти из примера <X size={16} />
          </button>
        </div>
      )}
      <h2>Где вам удобно жить?</h2>
      <h3>Точки притяжения</h3>
      {points.map((p, i) => (
        <div className="point-row" key={p.id}>
          <button
            className="edit-point"
            onClick={() => go({ kind: "edit", point: p })}
            aria-label={"Изменить точку " + p.name}
          >
            <b style={showContours ? { borderColor: pointColor(i), color: pointColor(i) } : undefined}>
              {i + 1}
            </b>
            <span>{p.name}</span>
            <Pencil size={14} />
          </button>
          <div className="address" title={p.address}>
            <small>{p.address}</small>
            <small>
              {TRANSPORT_LABELS[p.transport]?.label}
              {approx && " · " + distanceLabel(p)}
              {!approx && " · к " + String(p.arrivalHour).padStart(2, "0") + ":00"}
            </small>
          </div>
          <Limit
            disabled={busy}
            minutes={p.travelTimeMinutes}
            name={p.name}
            onChange={(n) => change("save", { ...p, travelTimeMinutes: n })}
          />
        </div>
      ))}
      <button className="outline" onClick={() => go({ kind: "add" })}>
        <Plus size={19} />
        Добавить точку притяжения
      </button>
      <section className="summary" aria-live="polite">
        <h3>
          {result?.optimalArea && <BadgeCheck size={23} />}
          {status}
        </h3>
        {result?.optimalArea && (
          <p>
            {limiting ? (
              other ? (
                <>
                  Зона «{limiting.name}» целиком внутри зоны «{other.name}». Поэтому зелёная область совпадает
                  с зоной «{limiting.name}».
                </>
              ) : (
                <>Зона «{limiting.name}» целиком входит во все остальные зоны. Она и выделена зелёным.</>
              )
            ) : points.length === 1 ? (
              "Зелёным показана зона для первой точки. Добавьте ещё одну, чтобы сравнить условия."
            ) : (
              "Зелёным выделена территория, которая подходит по времени для всех точек."
            )}
          </p>
        )}
        {approx && <small>Оценка по прямой. Радиусы условные, без учёта дорог и расписаний.</small>}
        {result && !result.optimalArea && (
          <p>Попробуйте увеличить время в пути или изменить способ передвижения.</p>
        )}
        {canCompare && (
          <button className="outline" onClick={() => setFocusArea((v) => !v)}>
            <Layers size={18} />
            {showContours ? "Приблизить результат" : "Показать зоны всех точек"}
          </button>
        )}
        {!!result?.districts?.length && <p>{result.districts.join(" · ")}</p>}
        {area.isError && (
          <button className="outline" onClick={() => setRetry((r) => r + 1)}>
            Повторить расчёт
          </button>
        )}
        <button className="text" onClick={() => go({ kind: "check" })}>
          <Search size={19} />
          Проверить конкретный адрес
        </button>
      </section>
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
            <RotateCcw size={15} />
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
            aria-label="Перейти на карте"
            value={city}
            onChange={(e) => {
              setCity(e.target.value);
              if (!initial) go(view.kind === "start" ? { kind: "add" } : view, true);
            }}
          >
            {Object.keys(cities).map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
          <ChevronDown size={16} />
        </div>
        <button aria-label="Как это работает" className="help" onClick={() => help.current?.showModal()}>
          <CircleHelp size={20} />
          <span>Как это работает</span>
        </button>
      </header>
      <CityMap
        points={points}
        area={result}
        checking={checking}
        selected={selected}
        center={cities[city]}
        picking={picking}
        preview={approx}
        showContours={showContours}
        onPick={choose}
        onEdit={(point) => {
          if (!checking) go({ kind: "edit", point });
          else choose(coords(point));
        }}
      >
        {picking ? (
          <button className="map-prompt" onClick={() => go(view)}>
            <X size={17} />
            Нажмите на карту · Отмена
          </button>
        ) : (
          !!points.length && (
            <div className="map-status">
              <House size={16} />
              <span>
                {status}
                {approx && <small>{demo ? "Пример · " : ""}Оценка по прямой, без учёта дорог</small>}
              </span>
            </div>
          )
        )}
        {folded && !picking && (
          <button className="show-panel" onClick={() => setFolded(false)}>
            <ChevronUp />
            {points.length ? "Точки притяжения · " + points.length : "Открыть панель"}
          </button>
        )}
        {!!points.length && !approx && <span className="provider">Маршруты 2ГИС</span>}
      </CityMap>
      <aside hidden={collapsed} ref={panel} className={initial ? "first" : ""}>
        <button className="fold" aria-label="Свернуть панель" onClick={() => setFolded(true)}>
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
              <p>Загружаем карту…</p>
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
                  <p>
                    {checking
                      ? "Укажите, откуда будете добираться до ваших точек притяжения."
                      : "Куда вам важно добираться из дома?"}
                  </p>
                  <SearchBox
                    label={checking ? "Адрес жилья" : "Адрес точки притяжения"}
                    onSelect={choose}
                    onMap={placing}
                  />
                </>
              )}
            </>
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
            Введите адрес или нажмите на карту. Для каждой точки выберите транспорт и максимальное время в
            пути.
          </p>
          <h3>2. Посмотрите, где искать жильё</h3>
          <p>
            Пунктир показывает границы зон отдельных точек. Цвет контура совпадает с цветом номера. Зелёная
            заливка показывает, где выполняются все условия. Если её нет, попробуйте увеличить время.
          </p>
          <h3>3. Проверьте адрес</h3>
          <p>Выберите конкретное место проживания и сравните время до каждой точки с лимитом.</p>
          <p>
            {approx
              ? "Сейчас работает модель по прямой. Пешком — 4,5 км/ч, транспорт — 14,4 км/ч, машина — 21 км/ч. Реальный путь зависит от дорог, пробок и расписаний."
              : "Зона рассчитана по данным 2ГИС с приближённым временем выезда. Точное время в пути может отличаться."}
          </p>
          <button className="primary" onClick={() => help.current?.close()}>
            Понятно
          </button>
        </div>
      </dialog>
    </div>
  );
}
