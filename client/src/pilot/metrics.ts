import { channel, type Action, type Outcome } from "@shared/metrics";

// A random first-party ID separate from map ownership. No fingerprinting or shared IDs.
const key = "fatera-metrics-v2";
const expiryKey = key + "-until";
const lifetime = 90 * 86400_000;
function visitorId() {
  if (
    localStorage.getItem("fatera-stats") === "no" ||
    navigator.doNotTrack === "1" ||
    (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl
  )
    return;
  const previous = localStorage.getItem(key);
  const until = Number(localStorage.getItem(expiryKey));
  if (previous && /^[a-f0-9]{32}$/.test(previous) && until > Date.now()) return previous;
  // getRandomValues is available on the isolated HTTP phone preview as well.
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  localStorage.setItem(key, id);
  localStorage.setItem(expiryKey, String(Date.now() + lifetime));
  return id;
}

let opening: Promise<unknown> | undefined;
export function measure(name: Outcome | "view" | "click", target?: Action) {
  try {
    const userId = visitorId();
    if (!userId) return;
    const url = new URL(location.href);
    const ref = document.referrer && new URL(document.referrer);
    const source = channel(
      url.searchParams.get("utm_source") || (ref && ref.origin !== url.origin ? ref.hostname : ""),
    );
    const props = JSON.stringify({ v: 2, target, demo: url.searchParams.get("example") === "1" });
    const send = () =>
      fetch("/api/events", {
        method: "POST",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, userId, source, props }),
      }).catch(() => {});
    // The report anchors the funnel at open. Submit it before the first impressions.
    if (name === "open") {
      opening ??= send();
    } else {
      if (!opening) measure("open");
      void opening?.then(send);
    }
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
    ref: (node: HTMLElement | null) => {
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
