import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Appearance, useColorScheme } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SystemUI from "expo-system-ui";

// Light / dark / follow the system, chosen in the You tab and remembered on this device. Same tokens as the web app
// (src/app/globals.css: :root for light, [data-theme="dark"] for dark), same names where there is one.
export type ThemePref = "light" | "dark" | "system";

export type Palette = {
  dark: boolean;
  // Chrome (headers, splash): navy in both, deeper in dark
  rail: string;
  onRail: string;
  navy: string; // wordmark navy; light lavender in dark
  // Brand and primary
  brand: string; // icons and graphics
  blue: string; // primary: buttons, links, active text
  blueDark: string;
  blueLight: string; // selected rows, mention pills
  onBlue: string; // text on a primary fill
  cyan: string;
  indigo: string;
  // Text
  text: string;
  muted: string; // secondary text (web zinc-500)
  faint: string; // placeholders, icons, disabled (web zinc-400)
  // Surfaces
  bg: string; // card: screens, sheets, message area
  page: string;
  surface: string; // hover/pressed rows, wells, chips
  line: string;
  lineStrong: string; // input borders
  ring: string; // cut-out around presence dots
  scrim: string;
  // Status
  red: string; // red text and icons on the card
  redText: string; // red text on a red well
  redFill: string; // solid red under white text (badges, decline)
  redBg: string;
  redLine: string;
  green: string; // presence, live, accepted
  greenText: string;
  greenFill: string; // solid green under white text
  greenBg: string;
  amberText: string;
  amberBg: string;
  amberLine: string;
  // @mentions
  mentionFg: string;
  mentionBg: string;
  meFg: string;
  meBg: string;
  // Inline code
  codeFg: string;
  // Task priority and type icon colours
  amber: string;
  orange: string;
  sky: string;
  violet: string;
  pink: string;
};

export const LIGHT: Palette = {
  dark: false,
  rail: "#0b105f",
  onRail: "#ffffff",
  navy: "#0b105f",
  brand: "#0678f5",
  blue: "#0563ce",
  blueDark: "#044fa6",
  blueLight: "#e7f0fe",
  onBlue: "#ffffff",
  cyan: "#00c4ed",
  indigo: "#1008d9",
  text: "#0f172a",
  muted: "#526077",
  faint: "#64748b",
  bg: "#ffffff",
  page: "#f8fafc",
  surface: "#f1f5f9",
  line: "#d9e1ec",
  lineStrong: "#b6c2d2",
  ring: "#ffffff",
  scrim: "rgba(0,0,0,0.4)",
  red: "#dc2626",
  redText: "#b91c1c",
  redFill: "#dc2626",
  redBg: "#fef2f2",
  redLine: "#fecaca",
  green: "#15803d",
  greenText: "#15803d",
  greenFill: "#15803d",
  greenBg: "#dcfce7",
  amberText: "#92400e",
  amberBg: "#fef3c7",
  amberLine: "#fde68a",
  mentionFg: "#0456b8",
  mentionBg: "#e7f0fe",
  meFg: "#92400e",
  meBg: "#fef3c7",
  codeFg: "#b91c1c",
  amber: "#d97706",
  orange: "#ea580c",
  sky: "#0284c7",
  violet: "#7c3aed",
  pink: "#db2777",
};

export const DARK: Palette = {
  dark: true,
  rail: "#080c3a",
  onRail: "#ffffff",
  navy: "#c7cbf0",
  brand: "#4d9fff",
  blue: "#4d9fff",
  blueDark: "#6fb1ff",
  blueLight: "#16294a",
  onBlue: "#06182e",
  cyan: "#38d6f5",
  indigo: "#8b85ff",
  text: "#f1f5f9",
  muted: "#a8b3c7",
  faint: "#8b97ad",
  bg: "#111a2e",
  page: "#0b1220",
  surface: "#1a2745",
  line: "#26334d",
  lineStrong: "#3a4a68",
  ring: "#111a2e",
  scrim: "rgba(0,0,0,0.6)",
  red: "#f26b6b",
  redText: "#fca5a5",
  redFill: "#dc2626",
  redBg: "#3b1219",
  redLine: "#4c1720",
  green: "#16a34a",
  greenText: "#4ade80",
  greenFill: "#15803d",
  greenBg: "#10301e",
  amberText: "#fcd34d",
  amberBg: "#33260f",
  amberLine: "#45320f",
  mentionFg: "#9cc8ff",
  mentionBg: "#16294a",
  meFg: "#fcd34d",
  meBg: "#3a2a0c",
  codeFg: "#fca5a5",
  amber: "#fbbf24",
  orange: "#fb923c",
  sky: "#7dd3fc",
  violet: "#c4b5fd",
  pink: "#f9a8d4",
};

const KEY = "tm-theme";

type Ctx = { pref: ThemePref; setPref: (p: ThemePref) => void; colors: Palette; ready: boolean };
const ThemeContext = createContext<Ctx>({ pref: "system", setPref: () => {}, colors: LIGHT, ready: true });

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [pref, setPrefState] = useState<ThemePref>("system");
  const [ready, setReady] = useState(false);
  // Appearance.setColorScheme (below) makes this the scheme the app is showing, so native pickers, alerts and the
  // keyboard follow the choice too; with "system" it is the phone's own setting
  const system = useColorScheme();

  useEffect(() => {
    AsyncStorage.getItem(KEY)
      .then((v) => v === "light" || v === "dark" ? v : "system")
      .catch(() => "system" as const)
      .then((p) => setPrefState(p))
      .finally(() => setReady(true));
  }, []);

  useEffect(() => {
    Appearance.setColorScheme(pref === "system" ? "unspecified" : pref);
  }, [pref]);

  const colors = (pref === "system" ? system === "dark" : pref === "dark") ? DARK : LIGHT;

  // The view behind everything (shows during transitions and keyboard moves) matches the page
  useEffect(() => {
    SystemUI.setBackgroundColorAsync(colors.bg).catch(() => {});
  }, [colors]);

  const setPref = useCallback((p: ThemePref) => {
    setPrefState(p);
    (p === "system" ? AsyncStorage.removeItem(KEY) : AsyncStorage.setItem(KEY, p)).catch(() => {});
  }, []);

  const value = useMemo(() => ({ pref, setPref, colors, ready }), [pref, setPref, colors, ready]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

// The navy sidebar palette, in light and dark alike: the web's .tm-sidebar overrides (src/app/globals.css) on the rail
export const sidebarPalette = (C: Palette): Palette => ({
  ...C,
  dark: true,
  bg: C.rail,
  page: C.rail,
  surface: "rgba(255,255,255,0.08)",
  line: "rgba(255,255,255,0.14)",
  lineStrong: "rgba(255,255,255,0.3)",
  ring: C.rail,
  blue: "#8cc4ff",
  blueDark: "#ffffff",
  blueLight: "rgba(255,255,255,0.12)",
  onBlue: "#06182e",
  text: "#ffffff",
  muted: "#c7cbf0",
  faint: "#c7cbf0",
});

// Everything inside uses the sidebar palette (the Home and DMs lists, which are the web's sidebar)
export function SidebarTheme({ children }: { children: ReactNode }) {
  const ctx = useContext(ThemeContext);
  const value = useMemo(() => ({ ...ctx, colors: sidebarPalette(ctx.colors) }), [ctx]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

// The palette for the theme showing now; components re-render when it changes
export const useColors = () => useContext(ThemeContext).colors;
export const useThemePref = () => useContext(ThemeContext);

// A text input / picker field: border, fill and text for the current theme (sizes are fixed)
export const makeField = (C: Palette) => ({ borderWidth: 1, borderColor: C.lineStrong, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, backgroundColor: C.bg }) as const;
export const useField = () => {
  const C = useColors();
  return useMemo(() => makeField(C), [C]);
};
