import { useAddressOptions } from "./use-address-options";
import { useState, useEffect, useRef } from "react";
import { Input } from "@/components/ui/input";
import { Loader2, Search } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { getUserId } from "@/lib/user-id";
import { track } from "@/lib/track";
import { searchAddress, type GeocodeResult } from "@/lib/map-utils";
import { getPointType, TRANSPORT_LABELS } from "@/lib/point-types";

interface CheckResult {
  pointId: number;
  type: string;
  transport: string;
  limitMinutes: number;
  minutes: number | null;
  withinLimit: boolean | null;
}

interface AddressCheckProps {
  onPointSelected: (point: { lat: number, lng: number } | null) => void;
}

// Lets the user paste a candidate flat address and see the real door-to-door
// travel time to each of their places (2GIS routing), rather than relying on
// the approximate zone alone.
export function AddressCheck({ onPointSelected }: AddressCheckProps) {
  const [query, setQuery] = useState("");
  const [suggestions, setSuggestions] = useState<GeocodeResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [isChecking, setIsChecking] = useState(false);
  const [checked, setChecked] = useState<{ name: string; results: CheckResult[] } | null>(null);
  // Don't re-search right after we fill the field from a picked suggestion.
  const [empty, setEmpty] = useState(false);
  const [failed, setFailed] = useState(false);
  const skipSearchRef = useRef(false);

  const menu = useAddressOptions(suggestions, item=>void check(item));

  // Search as the user types, same behaviour as the add-place form.
  useEffect(() => {
    setEmpty(false);
    setIsSearching(false);
    if (skipSearchRef.current) {
      skipSearchRef.current = false;
      return;
    }

    const trimmed = query.trim();
    if (trimmed.length < 3) {
      setSuggestions([]);
      return;
    }

    let active = true;
    setIsSearching(true);
    const timer = setTimeout(async () => {
      try {
        const choices = await searchAddress(trimmed);
        if (active) {
          setSuggestions(choices);
          setEmpty(choices.length === 0);
        }
      } catch {
        if (active) setSuggestions([]);
      } finally {
        if (active) setIsSearching(false);
      }
    }, 500);

    return () => { active = false; clearTimeout(timer); };
  }, [query]);

  const check = async (suggestion: GeocodeResult) => {
    if (isChecking) return;
    menu.hide();
    skipSearchRef.current = query !== suggestion.displayName;
    setSuggestions([]);
    setQuery(suggestion.displayName);
    onPointSelected({ lat: suggestion.latitude, lng: suggestion.longitude });
    setFailed(false);
    setIsChecking(true);
    setChecked(null);
    try {
      const response = await apiRequest("POST", "/api/check-address", {
        userId: getUserId(),
        lat: suggestion.latitude,
        lng: suggestion.longitude,
      });
      const data = (await response.json()) as { results: CheckResult[] };
      setChecked({ name: suggestion.displayName, results: data.results });

      // Step 4: they are now testing the answer against a real flat, which is
      // the strongest signal short of asking for their contact details.
      if (data.results.some(r => r.minutes !== null)) track("address_checked", {
        complete: data.results.every(r => r.minutes !== null),
        allWithinLimit: data.results.every((r) => r.withinLimit === true),
      });
    } catch {
      setFailed(true);
      setChecked(null);
    } finally {
      setIsChecking(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="text-xs font-medium text-slate-500 uppercase tracking-wide">
        Проверить адрес квартиры
      </div>
      <p className="text-xs text-slate-500">
        Выберите адрес из списка. Оценка маршрутов может отличаться от расчёта зоны на будний день.
      </p>

      <div className="relative" ref={menu.box}>
        <Input
          placeholder="Например: Славянский бульвар"
          value={query}
          aria-label="Адрес квартиры"
          {...menu.input}
          onKeyDown={(e)=>{
            menu.input.onKeyDown(e);
            if(!e.defaultPrevented && e.key==="Enter" && !e.nativeEvent.isComposing){
              const value=query.trim();
              if(/^[-+]?\d+(?:\.\d+)?\s*,\s*[-+]?\d+(?:\.\d+)?$/.test(value)){
                const [latitude,longitude]=value.split(",").map(Number);
                if(Math.abs(latitude)<=90 && Math.abs(longitude)<=180)void check({latitude,longitude,displayName:value});
              } else if(suggestions.length)menu.show();
            }
          }}
          disabled={isChecking}
          onChange={(e) => {
            menu.show();
            setQuery(e.target.value);
            setChecked(null);
            setSuggestions([]);
            setFailed(false);
            onPointSelected(null);
          }}
          autoComplete="off"
        />
        <span className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400">
          {isSearching ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Search className="w-4 h-4" />
          )}
        </span>

        {menu.visible && (
          <ul id={menu.id} role="listbox" className="absolute z-50 mt-1 w-full max-h-52 overflow-y-auto rounded-md border border-slate-200 bg-white shadow-lg">
            {suggestions.map((s, i) => (
              <li {...menu.option(i)} key={`${s.latitude},${s.longitude},${i}`}>
                <button
                  type="button"
                  tabIndex={-1} onClick={() => check(s)}
                  className="block w-full text-left px-3 py-2 text-sm text-slate-700 hover:bg-slate-100"
                >
                  {s.displayName}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {isChecking && (
        <div className="flex items-center gap-2 text-sm text-slate-500">
          <Loader2 className="w-4 h-4 animate-spin" />
          Считаем маршруты…
        </div>
      )}

      {empty && <p role="status" className="text-sm text-slate-600">Нет подсказок. Уточните адрес или вставьте координаты через запятую.</p>}
      {failed && <p role="alert" className="text-sm text-amber-900">Не удалось проверить квартиру. Выберите адрес ещё раз.</p>}
      {checked && (
        <div className="rounded-lg border border-slate-200 p-3 space-y-1">
          <p role="status" className="text-sm font-semibold text-slate-900">
            {checked.results.every(r => r.minutes === null)
              ? "Не удалось построить маршруты"
              : checked.results.some(r => r.minutes === null)
              ? "Часть маршрутов недоступна"
              : checked.results.every(r => r.withinLimit)
                ? "Адрес подходит по времени"
                : "Есть поездки дольше лимита"}
          </p>
          {checked.results.map((r) => {
            const info = getPointType(r.type);
            const t = TRANSPORT_LABELS[r.transport];
            if (r.minutes === null) {
              return (
                <div key={r.pointId} className="text-sm text-slate-500">
                  {info.emoji} {info.name} — не удалось посчитать
                </div>
              );
            }
            // Three states: fits, slightly over (within +20%), clearly over.
            const closeEnough = Math.round(r.limitMinutes * 1.2);
            const state =
              r.minutes <= r.limitMinutes
                ? {
                    icon: "✓",
                    cls: "bg-emerald-100 text-emerald-800 border-emerald-300",
                    hint: "Укладываетесь",
                  }
                : r.minutes <= closeEnough
                  ? {
                      icon: "≈",
                      cls: "bg-amber-100 text-amber-800 border-amber-300",
                      hint: "Чуть дольше лимита",
                    }
                  : {
                      icon: "✕",
                      cls: "bg-red-100 text-red-800 border-red-300",
                      hint: "Заметно дольше лимита",
                    };

            return (
              <div key={r.pointId} className="text-sm flex items-center justify-between gap-2">
                <span className="text-slate-700 truncate">
                  {info.emoji} {info.name} {t?.emoji}
                </span>
                <span
                  className={`${state.cls} border rounded-full px-2 py-0.5 font-semibold whitespace-nowrap`}
                  title={state.hint}
                >
                  {state.icon} {r.minutes} мин
                  <span className="font-normal opacity-70"> / {r.limitMinutes}</span>
                </span>
              </div>
            );
          })}
          <div className="flex flex-wrap gap-1.5 pt-2 border-t text-[11px]">
            <span className="bg-emerald-100 text-emerald-800 border border-emerald-300 rounded-full px-1.5">
              ✓ успеваете
            </span>
            <span className="bg-amber-100 text-amber-800 border border-amber-300 rounded-full px-1.5">
              ≈ чуть дольше
            </span>
            <span className="bg-red-100 text-red-800 border border-red-300 rounded-full px-1.5">
              ✕ не подходит
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
