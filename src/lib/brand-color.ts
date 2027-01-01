// A workspace's own color can be anything from black to white, so what sits on it (the top bar, rail and sidebar) is
// worked out from it: white or black text, whichever reads better, and everything else to match. Without a color
// none of these variables are set and globals.css has Workchime's own navy look.

type Rgb = [number, number, number];
const WHITE = "#ffffff";
const BLACK = "#000000";

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const luminance = (hex: string) => {
  const [r, g, b] = rgb(hex).map((n) => n / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** WCAG contrast ratio, 1 to 21 */
export function contrast(a: string, b: string) {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** `amount` of `top` laid over `under` */
export function mix(top: string, under: string, amount: number) {
  const u = rgb(under);
  return `#${rgb(top).map((c, i) => Math.round(c * amount + u[i] * (1 - amount)).toString(16).padStart(2, "0")).join("")}`;
}

// One of the two always reaches 4.58:1, so normal text passes WCAG AA on every color
export function brandVars(color: string): Record<`--tm-${string}`, string> {
  const on = contrast(WHITE, color) >= contrast(BLACK, color) ? WHITE : BLACK;
  // Selected and hovered rows are tinted toward the text, as on the navy, while there is contrast to spare.
  // On a mid-tone they go the other way, which makes the text on them easier to read instead of harder.
  const tint = contrast(on, color) >= 9 ? on : on === WHITE ? BLACK : WHITE;
  // Quieter text: as faint as it can be and still read on the color and on a selected row
  const reads = (c: string) => contrast(c, color) >= 4.5 && contrast(c, mix(tint, color, 0.14)) >= 4.5;
  const muted = [0.7, 0.75, 0.8, 0.85, 0.9, 0.95].map((a) => mix(on, color, a)).find(reads) ?? on;
  const link = on === WHITE && reads("#8cc4ff") ? "#8cc4ff" : on;
  return {
    "--tm-rail": color,
    "--tm-on-rail": on,
    "--tm-rail-muted": muted,
    "--tm-rail-tint": tint,
    "--tm-rail-accent": contrast("#00c4ed", color) >= 3 ? "#00c4ed" : on,
    "--tm-rail-link": link,
    "--tm-rail-on-link": on === WHITE ? "#06182e" : WHITE,
  };
}
