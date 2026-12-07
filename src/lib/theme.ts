// Theme preference: "system" follows the OS, or force light/dark.
// Applied as <html data-theme="light|dark">; tokens in index.css do the rest.
import { useSyncExternalStore } from "react";

export type ThemePref = "system" | "light" | "dark";

const KEY = "r2rack-theme";
const media = window.matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();

let pref: ThemePref = (localStorage.getItem(KEY) as ThemePref | null) ?? "system";

function apply() {
  const dark = pref === "dark" || (pref === "system" && media.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}

/** Call once before the first render to avoid a flash of the wrong theme. */
export function initTheme() {
  apply();
  media.addEventListener("change", () => pref === "system" && apply());
}

export function setTheme(next: ThemePref) {
  pref = next;
  localStorage.setItem(KEY, next);
  apply();
  listeners.forEach((l) => l());
}

export function useTheme(): ThemePref {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => pref,
  );
}
