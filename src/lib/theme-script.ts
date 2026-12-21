// Shared with lib/theme.ts. Kept out of that "use client" module so the server layout can inline the script as text.
export const THEME_KEY = "tm-theme";

// Runs in <head> before paint, on the app only (its own host, or /app locally): a saved or system dark theme
// is applied before the first frame. lib/theme.ts takes over once the app mounts.
export const THEME_SCRIPT = `(function(){try{var l=location;if(!(/^(app|admin)\\./.test(l.host)||/^\\/(app|desktop-auth)(\\/|$)/.test(l.pathname)))return;var p=localStorage.getItem("${THEME_KEY}");if(p==="dark"||(p!=="light"&&matchMedia("(prefers-color-scheme: dark)").matches))document.documentElement.dataset.theme="dark";}catch(e){}})();`;
