import { channel, type Action, type Outcome } from "@shared/metrics";

// This id cannot open or change a user's saved map.
let visitor: string | undefined;
function visitorId() {
  if (visitor) return visitor;
  const key = "fatera-metrics-v2";
  try {
    visitor = localStorage.getItem(key) || undefined;
  } catch {}
  if (!visitor) {
    visitor = crypto.randomUUID();
    try {
      localStorage.setItem(key, visitor);
    } catch {}
  }
  return visitor;
}
export function hasConsent() {
  try {
    return localStorage.getItem("fatera-stats") === "yes";
  } catch {
    return false;
  }
}
export function allowStats(value: boolean) {
  try {
    localStorage.setItem("fatera-stats", value ? "yes" : "no");
    visitor = undefined;
    seen.clear();
    if (value) measure("open");
    else localStorage.removeItem("fatera-metrics-v2");
  } catch {}
}
export function measure(name: Outcome | "view" | "click", target?: Action) {
  try {
    if (!hasConsent()) return;
    const url = new URL(location.href);
    const ref = document.referrer && new URL(document.referrer);
    const source = channel(
      url.searchParams.get("utm_source") || (ref && ref.origin !== url.origin ? ref.hostname : ""),
    );
    const props = JSON.stringify({ v: 2, target, demo: url.searchParams.get("example") === "1" });
    void fetch("/api/events", {
      method: "POST",
      referrerPolicy: "no-referrer",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, userId: visitorId(), source, props }),
    }).catch(() => {});
  } catch {
    /* Analytics must not block a map operation. */
  }
}

const seen = new Set<string>();
// One exposure per button per page and mode. Keep repeated clicks as a separate count.
export function measured(target: Action) {
  let observer: IntersectionObserver | undefined;
  let visible = false;
  function onVisibility() {
    if (visible && document.visibilityState === "visible") show();
  }
  function stop() {
    observer?.disconnect();
    document.removeEventListener("visibilitychange", onVisibility);
    visible = false;
  }
  const key = (new URLSearchParams(location.search).get("example") === "1" ? "example/" : "map/") + target;
  function show() {
    if (!seen.has(key)) {
      seen.add(key);
      measure("view", target);
    }
    stop();
  }
  return {
    ref: (node: HTMLButtonElement | null) => {
      stop();
      if (!node || seen.has(key) || typeof IntersectionObserver === "undefined") return;
      document.addEventListener("visibilitychange", onVisibility);
      observer = new IntersectionObserver(
        (entries) => {
          visible = (entries.at(-1)?.intersectionRatio ?? 0) >= 0.5;
          onVisibility();
        },
        { threshold: 0.5 },
      );
      observer.observe(node);
    },
    onClickCapture: () => {
      show();
      measure("click", target);
    },
  };
}
