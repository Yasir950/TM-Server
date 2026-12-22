// Runs in <head> before the page paints. On phones the on-screen keyboard doesn't shrink 100dvh (iOS Safari ignores
// interactive-widget=resizes-content), so Safari scrolled and panned the whole locked page to show the focused field:
// the app slid up, an empty band showed under it, and the page could be dragged up, down and sideways.
// This keeps --tm-vh equal to the visible height (the screen minus the keyboard) and --tm-vtop equal to how far iOS
// has panned the visible area down the page; .tm-app / .tm-screen are fixed to exactly that box, so they stay on screen
// wherever Safari pans. (A page that can't scroll is panned, not scrolled: scrollTo can't undo it, so we follow it.)
// Pinch-zoomed (scale > 1): the visible area is legitimately smaller and pannable, so nothing is touched.
export const VIEWPORT_SCRIPT = `(function(){try{var v=window.visualViewport;if(!v)return;var r=document.documentElement;function u(){if(v.scale>1.01){r.style.removeProperty("--tm-vh");r.style.removeProperty("--tm-vtop");return;}r.style.setProperty("--tm-vh",Math.round(v.height)+"px");r.style.setProperty("--tm-vtop",Math.max(0,Math.round(v.offsetTop))+"px");if(document.querySelector(".tm-app,.tm-screen")&&(window.scrollY||window.scrollX))window.scrollTo(0,0);}v.addEventListener("resize",u);v.addEventListener("scroll",u);u();}catch(e){}})();`;
