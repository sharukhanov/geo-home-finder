import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import type { GeocodeResult } from "@/lib/map-utils";

export function useAddressOptions(results: GeocodeResult[], choose: (item: GeocodeResult) => void) {
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const [index, focus] = useState(-1);
  const visible = expanded && results.length > 0;
  function hide() {
    setExpanded(false);
    focus(-1);
  }
  function show() {
    setExpanded(true);
    focus(-1);
  }
  useEffect(() => {
    function outside(e: PointerEvent) {
      if (!box.current?.contains(e.target as Node)) hide();
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, []);
  useEffect(() => {
    focus(-1);
  }, [results]);
  useEffect(() => {
    if (visible && index >= 0) document.getElementById(id + index)?.scrollIntoView({ block: "nearest" });
  }, [visible, index, id]);
  function key(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      hide();
    } else if (e.key === "Tab") hide();
    else if (results.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      setExpanded(true);
      focus(
        e.key === "ArrowDown" ? (index + 1) % results.length : index <= 0 ? results.length - 1 : index - 1,
      );
    } else if (visible && e.key === "Enter") {
      e.preventDefault();
      choose(results[index] ?? results[0]);
      hide();
    }
  }
  return {
    box,
    id,
    index,
    visible,
    show,
    hide,
    input: {
      role: "combobox",
      "aria-expanded": visible,
      "aria-controls": visible ? id : undefined,
      "aria-autocomplete": "list" as const,
      "aria-activedescendant": visible && index >= 0 ? id + index : undefined,
      onKeyDown: key,
      onFocus: show,
    },
    option: (i: number) => ({
      role: "option",
      id: id + i,
      "aria-selected": i === index,
      className: i === index ? "bg-blue-100" : "",
    }),
  };
}
