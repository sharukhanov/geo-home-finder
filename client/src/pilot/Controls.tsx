import { measured } from "./metrics";
import { useMemo, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  MapPinned,
  ChevronDown,
  BriefcaseBusiness,
  GraduationCap,
  Dumbbell,
  Palette,
  Users,
  ShoppingBag,
  Check,
  MapPin,
  Search,
  X,
  Bus,
  Car,
  Footprints,
  LoaderCircle,
  Pencil,
  Trash2,
} from "lucide-react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { TRANSPORT_CHOICES, POINT_TYPES } from "@/lib/point-types";
import { reverseGeocode, type GeocodeResult } from "@/lib/map-utils";
import { relevantPlaces, suggestions, type Point } from "./model";

export function SearchBox({
  onSelect,
  onMap,
  label,
}: {
  onSelect: (p: GeocodeResult) => void;
  onMap: () => void;
  label: string;
}) {
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<GeocodeResult[]>();
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState(-1);
  const [failed, setFailed] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController>();
  useEffect(() => () => pending.current?.abort(), []);
  const nearby = text.trim() ? suggestions(text).filter((p) => /^-?\d/.test(p.displayName)) : [];
  const options = results ?? nearby;
  function change(q: string) {
    pending.current?.abort();
    setText(q);
    setOpen(true);
    setResults(undefined);
    setBusy(false);
    setFailed(false);
    setActive(-1);
  }
  async function search() {
    if (!text.trim()) {
      field.current?.focus();
      return;
    }
    if (active >= 0 && options[active]) return onSelect(options[active]);
    if (
      nearby.length === 1 &&
      !results &&
      (nearby[0].displayName.toLowerCase() === text.trim().toLowerCase() ||
        /^-?\d+(\.\d+)?,\s*-?\d+(\.\d+)?$/.test(text.trim()))
    )
      return onSelect(nearby[0]);
    if (results?.length === 1) return onSelect(results[0]);
    pending.current?.abort();
    const ctrl = (pending.current = new AbortController());
    setBusy(true);
    setFailed(false);
    setOpen(true);
    try {
      const query = text.trim();
      const r = await fetch("/api/geocode/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ q: query, submitted: true }),
        signal: ctrl.signal,
      });
      if (!r.ok) throw Error();
      const items: GeocodeResult[] = await r.json();
      if (ctrl.signal.aborted) return;
      const seen = new Set<string>();
      setResults(
        [...relevantPlaces(items, text), ...nearby].filter((p) => {
          const key = p.displayName + "|" + p.latitude.toFixed(4) + "|" + p.longitude.toFixed(4);
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        }),
      );
    } catch {
      if (!ctrl.signal.aborted) setFailed(true);
    } finally {
      if (!ctrl.signal.aborted) setBusy(false);
    }
  }
  return (
    <section className="searchbox">
      <label htmlFor="find-point">{label}</label>
      <form
        className="finder"
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <Search size={21} />
        <input
          ref={field}
          id="find-point"
          type="text"
          autoComplete="off"
          maxLength={300}
          placeholder="Город, улица и номер дома"
          value={text}
          onChange={(e) => change(e.target.value)}
          onFocus={() => setOpen(true)}
          role="combobox"
          aria-expanded={open && options.length > 0}
          aria-controls="suggestions"
          aria-activedescendant={active >= 0 ? "place-" + active : undefined}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setOpen(false);
              setActive(-1);
            }
            if (options.length && ["ArrowUp", "ArrowDown"].includes(e.key)) {
              e.preventDefault();
              setOpen(true);
              const next =
                e.key === "ArrowDown"
                  ? (active + 1) % options.length
                  : active <= 0
                    ? options.length - 1
                    : active - 1;
              setActive(next);
              document.getElementById("place-" + next)?.scrollIntoView({ block: "nearest" });
            }
          }}
        />
        {text && (
          <>
            <button
              type="button"
              className="icon"
              aria-label="Очистить"
              onClick={() => {
                change("");
                field.current?.focus();
              }}
            >
              <X size={18} />
            </button>
            <button className="submit" disabled={busy} aria-label="Найти адрес">
              {busy ? <LoaderCircle className="animate-spin" /> : <ArrowRight />}
            </button>
          </>
        )}
      </form>
      {open && options.length > 0 && (
        <div role="listbox" id="suggestions" aria-label="Подсказки">
          {options.map((p, i) => (
            <button
              role="option"
              aria-selected={active === i}
              id={"place-" + i}
              key={i}
              onClick={() => onSelect(p)}
            >
              <MapPin size={16} />
              <span>
                {p.displayName}
                {options.some((o, j) => j !== i && o.displayName === p.displayName) && (
                  <small>
                    {p.latitude.toFixed(4)}, {p.longitude.toFixed(4)}
                  </small>
                )}
              </span>
            </button>
          ))}
        </div>
      )}
      {(failed || results?.length === 0) && (
        <small className="warn" role="alert">
          {failed
            ? "Поиск недоступен. Выберите точку на карте."
            : "Уточните адрес или выберите точку на карте."}
        </small>
      )}
      <button {...measured("pick")} className="primary" onClick={onMap}>
        <MapPinned size={20} />
        Выбрать на карте
      </button>
    </section>
  );
}

export function Limit({
  minutes,
  onChange,
  name,
  id,
  disabled = false,
}: {
  minutes: number;
  onChange: (n: number) => void;
  name: string;
  id?: string;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState(minutes);
  useEffect(() => setDraft(minutes), [minutes, disabled]);
  function commit(value: number) {
    if (value !== minutes) onChange(value);
  }
  return (
    <div className="limit">
      <output>до {draft} мин</output>
      <div className="track" style={{ "--progress": ((draft - 5) / 55) * 100 + "%" } as React.CSSProperties}>
        <input
          id={id}
          type="range"
          min={5}
          max={60}
          step={5}
          value={draft}
          aria-label={id ? undefined : "Время в пути до точки «" + name + "»"}
          aria-valuetext={draft + " минут"}
          disabled={disabled}
          onChange={(e) => setDraft(+e.target.value)}
          onPointerUp={(e) => commit(+e.currentTarget.value)}
          onPointerCancel={() => setDraft(minutes)}
          onKeyUp={(e) => {
            if (/Arrow|Page|Home|End/.test(e.key)) commit(+e.currentTarget.value);
          }}
        />
      </div>
    </div>
  );
}

export function useAddress(p: GeocodeResult) {
  const [resolved, setResolved] = useState<{ point: GeocodeResult; name: string }>();
  useEffect(() => {
    let current = true;

    if (/^[-\d.]+, [-\d.]+$/.test(p.displayName)) {
      const timer = setTimeout(() => {
        reverseGeocode({ lat: p.latitude, lng: p.longitude }).then((name) => {
          if (current) setResolved({ point: p, name });
        });
      }, 280);
      return () => {
        current = false;
        clearTimeout(timer);
      };
    }
  }, [p]);
  return resolved?.point === p ? resolved.name : p.displayName;
}

export function Editor({
  point,
  save,
  changeAddress,
  remove,
  approx,
  busy,
}: {
  point: Point;
  save: (point: Point) => void;
  changeAddress: (point: Point) => void;
  remove: () => void;
  approx: boolean;
  busy: boolean;
}) {
  const [draft, set] = useState(point);
  const p = { ...draft, latitude: point.latitude, longitude: point.longitude, address: point.address };
  const minutesEdited = useRef(!!point.id);
  const typeIcons = [BriefcaseBusiness, GraduationCap, Dumbbell, Palette, Users, ShoppingBag, MapPin];
  const location = useMemo(
    () => ({ latitude: point.latitude, longitude: point.longitude, displayName: point.address }),
    [point.latitude, point.longitude, point.address],
  );
  const address = useAddress(location);
  const [confirm, setConfirm] = useState(false);
  const icons = [Bus, Car, Footprints];
  return (
    <form
      className="editor"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        if (p.name.trim()) save({ ...p, address, name: p.name.trim() });
      }}
    >
      <h2>{p.id ? "Изменить точку" : "Новая точка притяжения"}</h2>
      <button type="button" className="location" onClick={() => changeAddress({ ...p, address })}>
        <MapPin size={18} />
        <span aria-live="polite">
          {/^[-\d.]+, [-\d.]+$/.test(address) ? (
            <>
              Метка на карте <small>{address}</small>
            </>
          ) : (
            address
          )}
        </span>
        <Pencil size={16} />
      </button>
      <label htmlFor="place-caption">Название точки</label>
      <div className="name-wrap">
        <input
          className="name"
          id="place-caption"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="done"
          required
          maxLength={80}
          value={p.name}
          onChange={(e) => set({ ...p, name: e.target.value })}
        />
        <Menu.Root>
          <Menu.Trigger className="type-trigger" type="button" aria-label="Выбрать тип точки">
            <ChevronDown size={18} />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Content
              className="fatera-types"
              align="end"
              sideOffset={6}
              collisionPadding={12}
              aria-label="Тип точки"
            >
              {POINT_TYPES.map((t, i) => {
                const Icon = typeIcons[i] ?? MapPin;
                const name = t.value === "fitness" ? "Спортзал" : t.name;
                return (
                  <Menu.Item
                    key={t.value}
                    onSelect={() => {
                      set({
                        ...p,
                        type: t.value,
                        name,
                        ...(!minutesEdited.current && { travelTimeMinutes: t.defaultMinutes }),
                        ...((!p.id || t.value !== p.type) && { arrivalHour: t.defaultArrivalHour }),
                      });
                    }}
                  >
                    <Icon size={18} />
                    {name}
                    {p.type === t.value && <Check size={17} />}
                  </Menu.Item>
                );
              })}
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>
      </div>
      <h3 id="transport-question">Как вы хотите добираться?</h3>
      <div className="modes" role="group" aria-labelledby="transport-question">
        {TRANSPORT_CHOICES.map((t, i) => {
          const Icon = icons[i];
          return (
            <button
              type="button"
              key={t.value}
              aria-pressed={p.transport === t.value}
              onClick={() => set({ ...p, transport: t.value })}
            >
              <Icon size={20} />
              {t.label}
            </button>
          );
        })}
      </div>
      <div className="time">
        <label htmlFor="point-minutes">Сколько времени на дорогу до точки?</label>
        <Limit
          id="point-minutes"
          name={p.name}
          minutes={p.travelTimeMinutes}
          onChange={(n) => {
            minutesEdited.current = true;
            set({ ...p, travelTimeMinutes: n });
          }}
        />
      </div>
      {approx && <p className="explain">Оценка по прямой без учёта дорог</p>}
      <div className="save-place">
        <button {...measured("save")} className="primary" disabled={!p.name.trim() || busy}>
          {p.id ? "Сохранить изменения" : "Добавить точку притяжения"}
        </button>
      </div>
      {!!p.id && (
        <button
          className="text danger"
          type="button"
          disabled={busy}
          onClick={() => (confirm ? remove() : setConfirm(true))}
        >
          <Trash2 size={17} />
          {confirm ? "Подтвердить удаление" : "Удалить точку"}
        </button>
      )}
    </form>
  );
}
