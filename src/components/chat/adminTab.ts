import { useSyncExternalStore } from "react";

// Which section of Admin is showing. Kept outside the page, so a button elsewhere can open the right section
// (setAdminTab("plan"), then setView("admin")) and coming back to Admin returns to the last one.
export type AdminTab = "overview" | "plan" | "members" | "security" | "branding" | "data" | "tracking" | "automation" | "integrations";

let current: AdminTab = "overview";
const listeners = new Set<() => void>();

export function setAdminTab(tab: AdminTab) {
  current = tab;
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const useAdminTab = () => useSyncExternalStore(subscribe, () => current, () => "overview" as AdminTab);
