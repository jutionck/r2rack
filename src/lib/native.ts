// Make the webview behave like a desktop app rather than a web page.
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow, type Effect } from "@tauri-apps/api/window";

export type Platform = "macos" | "windows" | "linux";

function detect(): Platform {
  const ua = navigator.userAgent;
  if (ua.includes("Macintosh")) return "macos";
  return ua.includes("Windows") ? "windows" : "linux";
}

function preview(): Platform | null {
  // Development only: `localStorage.setItem("r2rack-platform", "windows")` and reload
  // to see another system's look on this one.
  if (!import.meta.env.DEV) return null;
  const p = localStorage.getItem("r2rack-platform");
  return p === "macos" || p === "windows" || p === "linux" ? p : null;
}

/** The real system: decides window chrome (macOS draws traffic lights over ours). */
export const isMac = detect() === "macos";

/** The system whose look and habits the UI follows (see DESIGN.md → Platforms). */
export const platform: Platform = preview() ?? detect();

export function initNative() {
  // Platform hook for CSS: per-system tokens live in src/index.css.
  document.documentElement.dataset.platform = platform;
  void initMaterial();

  if (import.meta.env.PROD) {
    // No browser context menu (Reload / Inspect) except where text is editable or selectable.
    document.addEventListener("contextmenu", (e) => {
      const t = e.target as HTMLElement | null;
      if (!t?.closest("input, textarea, [contenteditable], .select-text")) e.preventDefault();
    });
    // No page reload shortcuts.
    document.addEventListener("keydown", (e) => {
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === "F5" || (mod && e.key.toLowerCase() === "r")) e.preventDefault();
    });
  }
}

/** Windows 11 or later (Mica doesn't exist before it). WebView2 reports 13+ for Windows 11. */
async function isWindows11(): Promise<boolean> {
  const data = (
    navigator as Navigator & {
      userAgentData?: { platform: string; getHighEntropyValues(hints: string[]): Promise<{ platformVersion?: string }> };
    }
  ).userAgentData;
  if (data?.platform !== "Windows") return false;
  const { platformVersion } = await data.getHighEntropyValues(["platformVersion"]);
  return parseInt(platformVersion ?? "0", 10) >= 13;
}

/**
 * Window material: the system draws a blurred, dark backdrop behind the window and
 * the sidebar lets it show through (vibrancy on macOS, Mica on Windows 11).
 * `<html data-material>` is set only once the backdrop is really there, so on
 * Windows 10, on Linux and in a browser the sidebar stays solid.
 */
async function initMaterial() {
  try {
    let material: string | null = null;
    if (isMac) {
      // Set up in tauri.macos.conf.json; Rust confirms this is the real window.
      material = await invoke<string | null>("window_material");
      if (material !== "vibrancy") material = null;
    } else if (await isWindows11()) {
      // Always the dark Mica, like the sidebar. The JS enum doesn't list it; Tauri accepts it.
      await getCurrentWindow().setEffects({ effects: ["micaDark" as Effect] });
      material = "mica";
    }
    if (material) document.documentElement.dataset.material = material;
  } catch {
    // No material: the solid sidebar is the fallback.
  }
}
