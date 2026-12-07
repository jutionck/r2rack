// Connection status: OS-level online/offline plus "R2 unreachable" when calls
// fail with network errors (timeouts, dropped connections).
import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";

export type NetState = "online" | "offline" | "unstable";

/** Messages produced by r2_client::classify / transfer for network failures. */
const NETWORK_ERROR = /could not reach|timed out|timeout|connection lost|dispatch failure|connection/i;

let online = typeof navigator === "undefined" ? true : navigator.onLine;
let unstableUntil = 0;
let state: NetState = online ? "online" : "offline";
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;

function recompute() {
  const next: NetState = !online ? "offline" : Date.now() < unstableUntil ? "unstable" : "online";
  if (next !== state) {
    state = next;
    listeners.forEach((l) => l());
  }
}

/**
 * WKWebView doesn't reliably fire online/offline, so the truth comes from a TCP probe
 * in Rust (`check_network`, no R2 request). Every 10 s while online, every 3 s while
 * offline so recovery shows quickly. Browser events only trigger an early probe.
 */
const PROBE_ONLINE_MS = 10_000;
const PROBE_OFFLINE_MS = 3_000;
let probeTimer: ReturnType<typeof setTimeout> | undefined;
let probing = false;

async function probe() {
  if (probing) return;
  probing = true;
  clearTimeout(probeTimer);
  try {
    online = await invoke<boolean>("check_network");
  } catch {
    online = navigator.onLine; // not running inside Tauri
  } finally {
    probing = false;
  }
  recompute();
  probeTimer = setTimeout(probe, online ? PROBE_ONLINE_MS : PROBE_OFFLINE_MS);
}

export function initNetwork() {
  window.addEventListener("online", probe);
  window.addEventListener("offline", () => {
    online = false;
    recompute();
    probe();
  });
  window.addEventListener("focus", probe);
  probe();
}

export function isNetworkError(message: string) {
  return NETWORK_ERROR.test(message);
}

/** Called when an R2 request failed because of the network. Clears itself after 30 s. */
export function reportNetworkError() {
  unstableUntil = Date.now() + 30_000;
  clearTimeout(timer);
  timer = setTimeout(recompute, 30_000);
  recompute();
}

/** Called when an R2 request succeeded. */
export function reportNetworkOk() {
  if (unstableUntil) {
    unstableUntil = 0;
    recompute();
  }
}

export function useNetwork(): NetState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}
