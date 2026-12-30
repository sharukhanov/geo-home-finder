import { useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { ChevronDown, ChevronUp } from "lucide-react";
import { getPointType, TRANSPORT_LABELS } from "@/lib/point-types";
import { FeedbackWidget } from "./feedback-widget";
import type { AttractionPoint } from "@shared/schema";
import type { Transport } from "@/lib/geo-types";

interface ResultCardProps {
  hasOptimal: boolean;
  districts: string[];
  points: AttractionPoint[];
  onRetry: () => void;
  approximate?: boolean;
  /** Ways of travelling 2GIS had no data for, when the result is approximate. */
  failedTransports?: Transport[];
}

export function ResultCard({
  hasOptimal,
  districts,
  points,
  onRetry,
  approximate = false,
  failedTransports = [],
}: ResultCardProps) {
  const [showDetails, setShowDetails] = useState(false);
  // On a phone this card covered the map with no way out, so it starts
  // collapsed to a single line there and expands on tap.
  const [collapsed, setCollapsed] = useState(
    () => typeof window !== "undefined" && window.innerWidth < 1024,
  );

  const title = approximate
    ? hasOptimal ? "Оценка по прямой" : "Маршруты недоступны"
    : hasOptimal ? "Зона поиска жилья" : "Общей зоны нет";
  const subtitle = approximate
    ? hasOptimal ? "Оранжевые круги не учитывают дороги, транспорт и пробки. Сверьте поездку перед просмотром."
      : "По прямой общую зону оценить не удалось. Попробуйте рассчитать маршруты позже."
    : hasOptimal
      ? points.length === 1 ? "Зелёным показана зона для одного места. Добавьте ещё одно, чтобы найти пересечение."
        : "В зелёной зоне поездки укладываются в ваши лимиты по оценке 2ГИС. Проверьте адрес квартиры в панели мест."
      : "Синим показаны зоны отдельных мест. Попробуйте увеличить один из лимитов на 5–10 минут.";
  const dot = approximate ? "bg-amber-500" : hasOptimal ? "bg-emerald-500" : "bg-blue-500";
  const missing = failedTransports.map(t => TRANSPORT_LABELS[t]?.label).filter(Boolean);

  if (collapsed) {
    return (
      <button
        type="button"
        onClick={() => setCollapsed(false)}
        className="absolute bottom-32 left-4 right-4 lg:bottom-7 lg:left-auto lg:right-4 lg:max-w-xs z-20 flex items-center gap-2 rounded-2xl bg-white/90 backdrop-blur-xl shadow-lg px-4 py-3 text-left"
      >
        <span
          className={
            "w-3 h-3 rounded-sm flex-none " +
            dot
          }
        />
        <span className="font-medium text-slate-900 text-sm truncate flex-1">{title}</span>
        <ChevronUp className="w-4 h-4 text-slate-400 flex-none" />
      </button>
    );
  }

  return (
    // Sits above the phone's bottom bar; back to the corner from lg up.
    <Card className="absolute bottom-32 left-4 right-4 lg:bottom-7 lg:left-auto lg:right-4 lg:max-w-xs z-20 rounded-2xl bg-white/95 backdrop-blur-xl border-slate-200/70 shadow-xl animate-in slide-in-from-bottom-2 duration-300 max-h-[40vh] overflow-y-auto">
      <CardContent className="p-4 space-y-2">
        <div className="flex items-start gap-2">
          <div className={`w-3 h-3 rounded-sm mt-1 flex-none ${dot}`} />
          <div className="flex-1" role="status">
            <h2 className="font-semibold text-slate-900">{title}</h2>
            <p className="text-sm text-slate-600 mt-1">{subtitle}</p>
          </div>
          <button type="button" onClick={() => setCollapsed(true)} aria-label="Свернуть"
            className="p-1 text-slate-500 hover:text-slate-800">
            <ChevronDown className="w-5 h-5" />
          </button>
        </div>
        {!!districts.length && <p className="text-sm text-slate-700">Районы рядом с зоной: {districts.slice(0, 8).join(", ")}</p>}
        {approximate && (
          <div className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-950">
            {points.some(p => p.travelTimeMinutes > 60)
              ? "Уменьшите время в пути до 60 минут для каждого места."
              : <>Нет ответа по маршрутам{missing.length ? ` (${missing.join(", ")})` : ""}.
                  <button type="button" className="block font-medium underline mt-1" onClick={onRetry}>Повторить расчёт</button></>}
          </div>
        )}

        <button
          type="button"
          onClick={() => setShowDetails((v) => !v)}
          className="flex items-center gap-1 text-xs text-blue-600 pt-1"
        >
          Как посчитали
          {showDetails ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
        </button>

        {showDetails && (
          <div className="text-xs text-slate-600 space-y-1 border-t pt-2">
            {points.map((point) => {
              const info = getPointType(point.type);
              const t = TRANSPORT_LABELS[point.transport];
              return (
                <div key={point.id}>
                  {info.emoji} {info.name} — {t?.emoji} до {point.travelTimeMinutes} мин, к{" "}
                  {String(point.arrivalHour).padStart(2, "0")}:00
                </div>
              );
            })}
            <div className="text-slate-500 pt-1">
              {approximate
                ? "Приблизительный расчёт по прямой линии."
                : "Оценка 2ГИС на будний день по московскому времени."}
            </div>
          </div>
        )}

        <FeedbackWidget
          context={{
            hasOptimal,
            approximate,
            districts: districts.slice(0,20),
            places: points.map((p) => ({
              type: p.type,
              transport: p.transport,
              limitMinutes: p.travelTimeMinutes,
              arrivalHour: p.arrivalHour,
            })),
          }}
        />
      </CardContent>
    </Card>
  );
}
