// Runs in <head> before the page paints. On phones the on-screen keyboard doesn't shrink 100dvh (iOS Safari ignores
// interactive-widget=resizes-content), so Safari scrolled and panned the whole locked page to show the focused field:
// the app slid up, an empty band showed under it, and the page could be dragged up, down and sideways.
// This keeps --tm-vh equal to the visible height (the screen minus the keyboard) for .tm-app / .tm-screen, and snaps
// the document back to the top-left whenever the browser moves it on a page that never scrolls itself.
// Pinch-zoomed (scale > 1): the visible area is legitimately smaller and pannable, so nothing is touched.
export const VIEWPORT_SCRIPT = `(function(){try{var v=window.visualViewport;if(!v)return;var r=document.documentElement;function u(){if(v.scale>1.01){r.style.removeProperty("--tm-vh");return;}r.style.setProperty("--tm-vh",Math.round(v.height)+"px");if(document.querySelector(".tm-app,.tm-screen")&&(window.scrollY||window.scrollX||v.offsetTop||v.offsetLeft))window.scrollTo(0,0);}v.addEventListener("resize",u);v.addEventListener("scroll",u);u();}catch(e){}})();`;
