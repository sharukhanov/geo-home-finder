import { ChevronDown, ChevronUp } from "lucide-react";
import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";

const mobile = "(max-width: 860px)";
const height = "--sheet-height";
function sizeSheet(sheet: HTMLElement, value: string) {
  sheet.toggleAttribute("data-sized", !!value);
  sheet.style.setProperty(height, value);
}

function canExpand(sheet: HTMLElement) {
  const available = sheet.parentElement!.querySelector(".city")!.clientHeight;
  const content = sheet.querySelector<HTMLElement>(".inner")!;
  return available > 64 && content.offsetHeight + 44 > sheet.clientHeight + 4;
}
const minHeight = 112;

type Drag = {
  id: number;
  x: number;
  y: number;
  start: number;
  previous: string;
};

// Keep the scroll position and any unsaved fields while changing the visible area of the map.
export default function PanelHandle({ fold }: { fold: () => void }) {
  const bar = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag>();
  const moved = useRef(false);
  const [canGrow, setCanGrow] = useState(false);

  useLayoutEffect(() => {
    const sheet = bar.current!.parentElement!;
    const media = window.matchMedia(mobile);
    const measure = () => {
      if (!drag.current) setCanGrow(media.matches && canExpand(sheet));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(sheet);
    observer.observe(sheet.querySelector(".inner")!);
    const reset = () => {
      drag.current = undefined;
      sizeSheet(sheet, '');
      measure();
    };
    media.addEventListener("change", reset);
    return () => {
      media.removeEventListener("change", reset);
      observer.disconnect();
      sizeSheet(sheet, '');
    };
  }, []);

  function start(e: PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || e.button !== 0) return;
    moved.current = false;
    if (!window.matchMedia(mobile).matches) return;
    const sheet = e.currentTarget.parentElement!;
    // Capture on the actual button so a stationary tap keeps its native click.
    const button = (e.target as Element).closest("button");
    if (!button) return;
    button.setPointerCapture(e.pointerId);
    drag.current = {
      id: e.pointerId, x: e.clientX, y: e.clientY, start: sheet.getBoundingClientRect().height,
      previous: sheet.style.getPropertyValue(height),
    };
  }

  function move(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dy = e.clientY - d.y;
    if (!moved.current && Math.hypot(e.clientX - d.x, dy) < 6) return;
    moved.current = true;
    const sheet = e.currentTarget.parentElement!;
    sizeSheet(sheet, Math.max(minHeight, d.start - dy) + "px");
  }

  function finish(e: PointerEvent<HTMLDivElement>, cancelled = false) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    if (!cancelled) move(e);
    drag.current = undefined;
    const sheet = e.currentTarget.parentElement!;
    if (cancelled) {
      moved.current = true;
      sizeSheet(sheet, d.previous);
    } else if (d.start - (e.clientY - d.y) < minHeight - 24 && moved.current) {
      fold();
    }
    setCanGrow(canExpand(sheet));
  }

  return (
    <div ref={bar} className="panel-handle"
      onPointerDown={start} onPointerMove={move} onPointerUp={e => finish(e)}
      onPointerCancel={e => finish(e, true)} onLostPointerCapture={e => finish(e, true)}
      onClickCapture={e => {
        if (moved.current && e.detail !== 0) e.stopPropagation();
      }}>
      <button type="button" className="fold" aria-label="Свернуть панель" onClick={fold}>
        <span>Свернуть</span><ChevronDown size={17} aria-hidden />
      </button>
      {canGrow && (
        <button type="button" className="expand-sheet" aria-label="Развернуть панель"
          onClick={() => sizeSheet(bar.current!.parentElement!, "100dvh")}>
          <ChevronUp size={17} aria-hidden />Развернуть
        </button>
      )}
    </div>
  );
}
