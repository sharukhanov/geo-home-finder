import { Dialog, DialogContent, DialogHeader, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ArrowLeft } from "lucide-react";

interface MethodologyProps {
  open: boolean;
  onClose: () => void;
  // Shown when opened from the onboarding, so the user can go back to it.
  showBack?: boolean;
}

// Answers the question users ask most often: how is the zone calculated?
export function Methodology({ open, onClose, showBack = false }: MethodologyProps) {
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-xl">Как считается зона</DialogTitle>
          <DialogDescription className="sr-only">Что учитывается при расчёте времени в пути.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-sm text-slate-700">
          <p>Для каждого места мы просим 2ГИС построить зону, из которой можно доехать до него за выбранное время. Учитываем транспорт для каждого места отдельно.</p>
          <div className="space-y-3">
            <p className="rounded-xl p-3 bg-emerald-50 text-emerald-950"><strong>Зелёная зона.</strong> Здесь сходятся все условия. На границе проверьте маршрут от конкретного дома.</p>
            <p className="rounded-xl p-3 bg-blue-50 text-blue-950"><strong>Синие зоны.</strong> Общей части нет. Попробуйте увеличить время для одного места.</p>
            <p className="rounded-xl p-3 bg-amber-50 text-amber-950"><strong>Оранжевые круги.</strong> Маршруты недоступны. Это грубая оценка по прямой со скоростью 18 км/ч для всех способов поездки. Для пеших маршрутов она особенно неточна.</p>
          </div>
          <p><strong>Когда выезжать.</strong> Если к 9:00 нужно быть на работе и на дорогу есть 40 минут, запрашиваем выезд в 8:20 ближайшего следующего буднего дня по Москве. Праздники не учитываем.</p>
          <p><strong>Адрес квартиры.</strong> Отдельно запрашиваем маршруты от дома до ваших мест без заданного часа. Результат может отличаться из-за пробок и расписания. Сверьте его перед поездкой.</p>
          <p className="text-xs text-slate-600">Маршруты даёт <a className="underline" href="https://dev.2gis.ru" target="_blank" rel="noreferrer">2ГИС</a>. Карта OpenStreetMap. Объявлений здесь нет.</p>

          {showBack && (
            <Button variant="outline" className="w-full" onClick={onClose}>
              <ArrowLeft className="w-4 h-4 mr-2" />
              Назад
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
