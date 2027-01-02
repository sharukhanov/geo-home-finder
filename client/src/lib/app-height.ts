/**
 * Publishes the *actually visible* height of the page as `--app-h`.
 *
 * `100dvh` is supposed to do this, but on iOS Safari it lags behind the
 * toolbars: the bottom of a full-height layout can end up hidden underneath
 * them, which is how the sheet's footer button went missing on phones.
 * `visualViewport.height` is what the user can really see, so we lay out
 * against that instead and keep `dvh` only as a fallback.
 */
export function trackAppHeight() {
  const vv = window.visualViewport;

  const apply = () => {
    if (vv && vv.scale > 1.01) return; // respect pinch-to-zoom
    const h = vv?.height ?? window.innerHeight;
    const root = document.documentElement;
    root.style.setProperty("--app-top", Math.max(0, vv?.offsetTop ?? 0) + "px");
    const keyboard = document.activeElement instanceof HTMLInputElement && h < window.innerHeight - 100;
    root.toggleAttribute("data-keyboard", keyboard);
    if (keyboard)
      requestAnimationFrame(() => {
        const input = document.activeElement;
        const panel = input?.closest("aside");
        if (!input || !panel) return;
        const field = input.getBoundingClientRect(),
          box = panel.getBoundingClientRect();
        if (field.top < box.top + 10) panel.scrollTop += field.top - box.top - 10;
        else if (field.bottom > box.bottom - 12) panel.scrollTop += field.bottom - box.bottom + 12;
      });
    document.documentElement.style.setProperty("--app-h", `${Math.round(h)}px`);
  };

  apply();
  document.addEventListener("focusin", apply);
  document.addEventListener("focusout", () => requestAnimationFrame(apply));
  window.addEventListener("pageshow", apply);
  vv?.addEventListener("resize", apply);
  vv?.addEventListener("scroll", apply);
  window.addEventListener("resize", apply);
  window.addEventListener("orientationchange", () => {
    // The new size isn't readable until after the rotation settles.
    setTimeout(apply, 250);
  });
}
