const host = "https://tiles.openfreemap.org";
export function mapUrl(url: string) {
  if (typeof document !== "undefined" && url.startsWith(host + "/") &&
      document.querySelector('meta[name="fatera-phone-map"]')) {
    return location.origin + "/preview-map" + url.slice(host.length);
  }
  return url;
}

// Keep cancellation working on browsers without AbortSignal.any or AbortSignal.timeout.
export async function fetchMap<T>(
  url: string, parent: AbortSignal, read: (response: Response) => Promise<T>,
) {
  const ctrl = new AbortController();
  const cancel = () => ctrl.abort();
  if (parent.aborted) throw new DOMException("Cancelled", "AbortError");
  parent.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, 14000);
  try {
    const response = await fetch(mapUrl(url), { signal: ctrl.signal });
    if (!response.ok) throw Error("Map data unavailable");
    return await read(response);
  } finally {
    clearTimeout(timer);
    parent.removeEventListener("abort", cancel);
  }
}
