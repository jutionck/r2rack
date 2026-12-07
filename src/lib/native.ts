// Make the webview behave like a desktop app rather than a web page.

export const isMac = navigator.userAgent.includes("Macintosh");

export function initNative() {
  // Platform hook for CSS / layout (macOS draws traffic lights over our chrome).
  document.documentElement.dataset.platform = isMac ? "mac" : "other";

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
