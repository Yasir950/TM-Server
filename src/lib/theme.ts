"use client";

import { useEffect, useSyncExternalStore } from "react";
import { THEME_KEY as KEY } from "./theme-script";

// Light / dark / follow the system, chosen in the profile menu and remembered on this device.
// Only the app is themed: app/app/page.tsx applies it to <html data-theme> while mounted (sign-in, loaders and the
// signed-in app alike), the public site stays light.
// app/layout.tsx applies the saved choice before first paint (lib/theme-script.ts) so a dark app doesn't flash white.
export type ThemePref = "light" | "dark" | "system";

const listeners = new Set<() => void>();

const read = (): ThemePref => {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
};

export function setThemePref(pref: ThemePref) {
  try {
    if (pref === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, pref);
  } catch {}
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  mq.addEventListener("change", l);
  window.addEventListener("storage", l);
  return () => {
    listeners.delete(l);
    mq.removeEventListener("change", l);
    window.removeEventListener("storage", l);
  };
};

export const useThemePref = () => useSyncExternalStore(subscribe, read, () => "system" as ThemePref);

export const resolveTheme = (pref: ThemePref): "light" | "dark" =>
  pref === "system" ? (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : pref;

// The theme actually showing, updated when the choice or the system setting changes
export const useResolvedTheme = () => useSyncExternalStore(subscribe, () => resolveTheme(read()), () => "light" as const);

// Mount once at the app route: keeps <html data-theme> in step with the choice and the system setting
export function useApplyTheme() {
  const pref = useThemePref();
  useEffect(() => {
    const apply = () => {
      const theme = resolveTheme(pref);
      document.documentElement.dataset.theme = theme;
      document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#080c3a" : "#0b105f");
    };
    apply();
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", apply);
    return () => {
      mq.removeEventListener("change", apply);
      delete document.documentElement.dataset.theme;
    };
  }, [pref]);
}

