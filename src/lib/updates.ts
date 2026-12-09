// App updates from the signed GitHub release feed (tauri-plugin-updater).
import { useSyncExternalStore } from "react";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { getVersion } from "@tauri-apps/api/app";
import { previousVersion } from "./releaseNotes";
import { errorMessage } from "./api";

export type UpdateState =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "current"; checkedAt: number }
  | { status: "available"; version: string; notes: string | null }
  | { status: "installing"; version: string; done: number; total: number | null }
  | { status: "error"; error: string };

let state: UpdateState = { status: "idle" };
let update: Update | null = null;
let dismissed = false;
const listeners = new Set<() => void>();

function set(next: UpdateState) {
  state = next;
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useUpdate(): UpdateState {
  return useSyncExternalStore(subscribe, () => state);
}

/** Banner visibility: an available update the user hasn't closed this session. */
export function useUpdateBanner(): UpdateState | null {
  const s = useUpdate();
  return s.status === "available" && !dismissed ? s : s.status === "installing" ? s : null;
}

export function dismissUpdate() {
  dismissed = true;
  listeners.forEach((l) => l());
}

/** `quiet` is the automatic check at startup: failures (offline, no feed yet) stay silent. */
export async function checkForUpdates(quiet = false) {
  if (state.status === "checking" || state.status === "installing") return;
  set({ status: "checking" });
  try {
    update = await check({ timeout: 20_000 });
    if (update) set({ status: "available", version: update.version, notes: update.body?.trim() || null });
    else set({ status: "current", checkedAt: Date.now() });
  } catch (e) {
    set(quiet ? { status: "idle" } : { status: "error", error: friendly(errorMessage(e)) });
  }
}

/** Downloads, verifies the signature, installs, then restarts the app. */
export async function installUpdate() {
  if (!update || state.status !== "available") return;
  const version = update.version;
  let done = 0;
  let total: number | null = null;
  set({ status: "installing", version, done, total });
  try {
    await update.downloadAndInstall((ev) => {
      if (ev.event === "Started") total = ev.data.contentLength ?? null;
      else if (ev.event === "Progress") done += ev.data.chunkLength;
      set({ status: "installing", version, done, total });
    });
    await relaunch();
  } catch (e) {
    set({ status: "error", error: friendly(errorMessage(e)) });
  }
}

function friendly(message: string) {
  if (/404|not found|valid release json/i.test(message)) return "No update information is published yet";
  if (/signature/i.test(message)) return "The update's signature didn't match, so it wasn't installed";
  if (/network|connect|dns|timed out|timeout/i.test(message)) return "Can't reach GitHub to check for updates";
  return message;
}

/** Resolves to the new version once, on the first launch after an update; otherwise null. */
export const justUpdated: Promise<string | null> = getVersion()
  .then((v) => (previousVersion(v) ? v : null))
  .catch(() => null);

// One quiet check shortly after launch; never in the background after that.
if (import.meta.env.PROD) setTimeout(() => checkForUpdates(true), 5_000);
