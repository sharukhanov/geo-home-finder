import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

interface OnboardingProps {
  open: boolean;
  onClose: () => void;
  onShowMethodology: () => void;
}

const STEPS = [
  "Отметьте работу, учёбу или другие важные места.",
  "Для каждого выберите транспорт и время в пути.",
  "Проверьте адрес квартиры из объявления.",
];

/**
 * First-visit explainer.
 *
 * Led by a real result rather than a description of one. Most visitors arrive
 * from a link in a social app, give the screen a second, and do not read: a
 * picture of the answer makes the case in that second, where three paragraphs
 * about how it works do not.
 */
export function Onboarding({ open, onClose, onShowMethodology }: OnboardingProps) {
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      {/* The buttons sit outside the scrolling area so they are always on
          screen. Letting the whole dialog scroll instead meant that on a short
          screen the picture pushed "Перейти к карте" below the fold, and a
          dialog that scrolls does not look like one that scrolls. */}
      <DialogContent className="max-w-lg p-0 max-h-[90vh] overflow-hidden flex flex-col gap-0">
        <div className="overflow-y-auto">
        {/* Dimensions are set so the dialog does not resize under the reader
            when the picture arrives. */}
        <img
          src="/onboarding-result.jpg"
          width={1720}
          height={860}
          alt="Карта Москвы: зелёным отмечены районы, из которых и до работы в Сити, и до МГУ можно доехать на метро за 40 минут."
          // Shown at the ratio it was captured at, so nothing is ever cropped.
          // A taller picture trimmed to fit cut off the top of the map, and
          // with it one of the two places the caption is about.
          className="w-full aspect-[2/1] object-cover bg-slate-100"
        />

        <div className="px-6 pt-4 text-center">
          {/* The heading doubles as the dialog's accessible name, so screen
              readers announce what just opened instead of "dialog". */}
          <DialogTitle className="text-xl font-bold text-slate-900">
            Где жить, чтобы меньше ездить?
          </DialogTitle>
          <DialogDescription className="sr-only">Как подобрать удобную зону проживания.</DialogDescription>
          <p className="text-sm text-slate-600 mt-2">
            В этом примере до офиса в Москва-Сити и до МГУ нужно добираться за 40 минут. Зелёным отмечены места, которые подходят для обеих поездок.
          </p>
        </div>

        <div className="px-6 pt-4 space-y-2">
          {STEPS.map((step, i) => (
            <div key={step} className="flex items-center gap-3 text-sm text-slate-700">
              <span className="grid place-items-center h-6 w-6 rounded-full bg-emerald-50 text-emerald-800 font-semibold flex-none">{i + 1}</span>
              {step}
            </div>
          ))}
          </div>

        </div>

        <div className="p-6 pt-4 space-y-2 border-t border-slate-100 bg-white">
          <Button className="w-full rounded-xl bg-emerald-700 hover:bg-emerald-800" size="lg" onClick={onClose}>
            Перейти к карте
          </Button>
          <Button
            variant="ghost"
            className="w-full text-slate-500"
            onClick={onShowMethodology}
          >
            Как рассчитывается зона
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
