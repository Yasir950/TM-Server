// Runs in <head> before the page paints (stringified into an inline script, so no imports).
// On phones the on-screen keyboard doesn't shrink 100dvh (iOS Safari ignores interactive-widget=resizes-content), and
// iOS pans the visible area down a page that can't scroll to show the focused field: the app slid up with an empty
// band under it. This keeps --tm-vh equal to the visible height (screen minus keyboard) and --tm-vtop equal to how far
// iOS has panned; .tm-app / .tm-screen are fixed to exactly that box (globals.css), so they stay on screen.
// iOS sends its viewport events late (often only when the keyboard animation has finished, seconds later on close), so
// around every focus change and viewport event the box is re-read every frame for a while instead of waiting for them.
// Pinch-zoomed (scale > 1): the visible area is legitimately smaller and pannable, so nothing is touched.
function viewportSync() {
  try {
    const v = window.visualViewport;
    if (!v) return;
    const vv = v;
    const root = document.documentElement;
    let height = "";
    let top = "";
    let until = 0;
    let frame = 0;
    const apply = () => {
      if (vv.scale > 1.01) {
        if (height) {
          root.style.removeProperty("--tm-vh");
          root.style.removeProperty("--tm-vtop");
          height = top = "";
        }
        return;
      }
      const h = Math.round(vv.height) + "px";
      const t = Math.max(0, Math.round(vv.offsetTop)) + "px";
      if (h !== height) root.style.setProperty("--tm-vh", (height = h));
      if (t !== top) root.style.setProperty("--tm-vtop", (top = t));
      // iOS sometimes leaves a locked page scrolled after the keyboard closes
      if ((window.scrollY || window.scrollX) && document.querySelector(".tm-app,.tm-screen")) window.scrollTo(0, 0);
    };
    const tick = () => {
      apply();
      frame = performance.now() < until ? requestAnimationFrame(tick) : 0;
    };
    const watch = () => {
      until = performance.now() + 1200;
      apply();
      if (!frame) frame = requestAnimationFrame(tick);
    };
    vv.addEventListener("resize", watch);
    vv.addEventListener("scroll", watch);
    window.addEventListener("scroll", watch, { passive: true });
    document.addEventListener("focusin", watch);
    document.addEventListener("focusout", watch);
    apply();
  } catch {}
}

export const VIEWPORT_SCRIPT = `(${viewportSync.toString()})();`;
