import { allowStats, hasConsent } from "./metrics";
import { useState, type RefObject } from "react";
import { ArrowRight, Bus, Footprints, X, House } from "lucide-react";
import { pointColor } from "./model";

const steps = [
  [
    "Отметьте важные места",
    "Введите адрес или нажмите на карту. Добавьте работу, учёбу или другие места, куда часто ездите.",
  ],
  [
    "Задайте время в пути",
    "Выберите способ передвижения и время на дорогу из дома. Для каждой точки можно задать свои условия.",
  ],
  [
    "Где искать жильё?",
    "Внутри синего пунктира вы успеете на работу за 30 минут, внутри оранжевого — на учёбу за 15. В зелёной зоне выполняются оба условия.",
  ],
];

function ExampleMap({ step }: { step: number }) {
  return (
    <svg viewBox="0 0 360 174" className="guide-map" aria-hidden="true">
      <rect width="360" height="174" fill="#192d3e" />
      <path fill="#17453f" d="M0 16L73 0 93 37 18 63ZM265 130L333 95 360 147V174H292Z" />
      <g fill="none" stroke="#374d5f" strokeWidth="3" transform="rotate(-21 180 87)">
        {Array.from({ length: 13 }, (_, i) => (
          <path key={i} d={`M${i * 35 - 35} -80v330`} />
        ))}
        {Array.from({ length: 9 }, (_, i) => (
          <path key={i} d={`M-50 ${i * 32 - 56}h460`} />
        ))}
      </g>
      <path d="M-20 142C62 170 63 94 158 126S242 36 385 56" fill="none" stroke="#25658a" strokeWidth="17" />
      <path
        d="M-10 89L112 42 204 84 370 17M71 190L220 7 284 180"
        stroke="#586d80"
        strokeWidth="5"
        fill="none"
      />
      {step === 2 && (
        <>
          <path
            d="M50 79L81 35 134 14 178 31 204 70 195 121 159 149 77 133Z"
            fill="#93baff18"
            stroke={pointColor(0)}
            strokeDasharray="5 4"
            strokeWidth="2"
          />
          <path
            d="M145 84L178 31 249 20 307 56 322 107 274 154 195 121Z"
            fill="#ffbf7818"
            stroke={pointColor(1)}
            strokeDasharray="5 4"
            strokeWidth="2"
          />
          <path d="M145 84L178 31 204 70 195 121Z" stroke="#60edc0" fill="#289f80" strokeWidth="3" />
          <House x="165" y="65" size={25} color="white" />
        </>
      )}
      {[
        [97, 88, "Работа", "30 мин"],
        [259, 115, "Учёба", "15 мин"],
      ].map(([x, y, name, time], i) => {
        const Icon = i ? Footprints : Bus;
        return (
          <g key={i} transform={`translate(${x} ${y})`}>
            <path
              d="M0 0 Q-17 -15 -17 -23 A17 17 0 1 1 17 -23 Q17 -14 0 0"
              fill={pointColor(i)}
              stroke="#0d1b29"
              strokeWidth="3"
            />
            <text y="-17" fontWeight="700" fontSize="16" textAnchor="middle" fill="#0d1b29">
              {i + 1}
            </text>
            {step !== 2 && (
              <g>
                <rect x="-48" y="2" width="96" height="31" rx="9" fill="#0d1b29" />
                {step === 1 && <Icon x="-38" y="9" size={17} color={pointColor(i)} />}
                <text
                  y="23"
                  x={step === 1 ? 10 : 0}
                  fontWeight="600"
                  fontSize="15"
                  textAnchor="middle"
                  fill="white"
                >
                  {step === 1 ? time : name}
                </text>
              </g>
            )}
          </g>
        );
      })}
    </svg>
  );
}

export default function Guide({ dialog, approx }: { dialog: RefObject<HTMLDialogElement>; approx: boolean }) {
  const [step, setStep] = useState(0);
  const last = step === steps.length - 1;
  const close = () => dialog.current?.close();
  return (
    <dialog
      ref={dialog}
      className="guide"
      aria-label="Как это работает"
      onClose={() => setStep(0)}
      onClick={(e) => {
        if (e.target === dialog.current) close();
      }}
    >
      <div>
        <div className="guide-top" tabIndex={-1}>
          Как это работает
          <button className="close" aria-label="Закрыть" onClick={close}>
            <X size={20} />
          </button>
        </div>
        <ExampleMap step={step} />
        <section aria-live="polite">
          <h2>{steps[step][0]}</h2>
          <p>{steps[step][1]}</p>
          {last && (
            <p>
              {approx
                ? "Это оценка по прямой без учёта дорог."
                : "Это прогноз на ближайший будний день. Время в пути может отличаться."}
            </p>
          )}
        </section>
        {last && (
          <label className="stats-choice">
            <input
              type="checkbox"
              defaultChecked={hasConsent()}
              onChange={(e) => allowStats(e.target.checked)}
            />
            Разрешить статистику нажатий и возвратов
          </label>
        )}
        <div className="guide-nav">
          {step > 0 && <button onClick={() => setStep(step - 1)}>Назад</button>}
          <span>
            {step + 1} из {steps.length}
          </span>
          <button className="primary" onClick={() => (last ? close() : setStep(step + 1))}>
            {last ? "Понятно" : "Далее"}
            {!last && <ArrowRight size={17} />}
          </button>
        </div>
        <a className="privacy-link" href="/privacy" target="_blank" rel="noreferrer">
          Как мы храним данные
        </a>
      </div>
    </dialog>
  );
}
