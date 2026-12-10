// Global transfer store, fed by `transfer-update` events from Rust.
import { useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, type Job } from "./api";
import { isNetworkError, reportNetworkError } from "./network";
import { listingCache, listingKey } from "./browseCache";

export interface JobView extends Job {
  /** Smoothed bytes/second while running. */
  speed: number;
  /** Cancel was clicked and the job hasn't stopped yet. */
  canceling: boolean;
  /** Set when the cancel request itself failed. */
  cancelError?: string;
}

const jobs = new Map<string, JobView>();
const samples = new Map<string, { t: number; bytes: number }>();
const canceling = new Set<string>();
let snapshot: JobView[] = [];
const listeners = new Set<() => void>();

function publish() {
  snapshot = [...jobs.values()].sort((a, b) => b.createdAt - a.createdAt);
  listeners.forEach((l) => l());
}

/** Called once when an upload, copy, move, rename or delete finishes; the Browser reloads affected folders. */
const writeListeners = new Set<(job: Job) => void>();
export function onWriteFinished(cb: (job: Job) => void) {
  writeListeners.add(cb);
  return () => {
    writeListeners.delete(cb);
  };
}

export function upsertJob(job: Job) {
  const prevStatus = jobs.get(job.id)?.status;
  if (job.target && isFinished(job) && prevStatus && !isFinished({ status: prevStatus })) {
    // Cached listings of the target folder (and, for a move, the source bucket) are stale.
    const t = job.target;
    listingCache.delete(listingKey({ accountId: t.accountId, bucket: t.bucket, prefix: t.prefix }));
    if (job.mode === "move" || job.mode === "rename" || job.mode === "delete" || job.mode === "metadata") {
      const src = `${job.accountId}\u0000${job.bucket}\u0000`;
      for (const k of listingCache.keys()) if (k.startsWith(src)) listingCache.delete(k);
    }
    // Search indexes of the written buckets are stale too.
    api.forgetSearch(t.accountId, t.bucket).catch(() => {});
    if (job.mode !== "upload") api.forgetSearch(job.accountId, job.bucket).catch(() => {});
    writeListeners.forEach((l) => l(job));
  }
  if (job.status === "error" && prevStatus !== "error" && isNetworkError(`${job.error} ${job.failures.join(" ")}`)) {
    reportNetworkError();
  }
  const now = performance.now();
  const prev = jobs.get(job.id);
  const sample = samples.get(job.id);
  let speed = prev?.speed ?? 0;
  if (job.status === "running" && sample && now > sample.t) {
    // Skipped (already synced) files add to bytesDone instantly; they aren't throughput.
    const inst = ((job.bytesDone - job.bytesSkipped - sample.bytes) / (now - sample.t)) * 1000;
    speed = speed ? speed * 0.7 + Math.max(0, inst) * 0.3 : Math.max(0, inst);
  } else if (job.status !== "running") {
    speed = 0;
  }
  samples.set(job.id, { t: now, bytes: job.bytesDone - job.bytesSkipped });
  if (isFinished(job)) canceling.delete(job.id);
  jobs.set(job.id, { ...job, speed, canceling: canceling.has(job.id), cancelError: undefined });
  publish();
}

export async function cancelJob(id: string) {
  const j = jobs.get(id);
  if (!j || isFinished(j)) return;
  canceling.add(id);
  jobs.set(id, { ...j, canceling: true, cancelError: undefined });
  publish();
  try {
    await api.cancelTransfer(id);
  } catch (e) {
    canceling.delete(id);
    const cur = jobs.get(id);
    if (cur) jobs.set(id, { ...cur, canceling: false, cancelError: `Could not cancel: ${String(e)}` });
    publish();
  }
}

export async function pauseJob(id: string) {
  try {
    await api.pauseTransfer(id);
  } catch (e) {
    const cur = jobs.get(id);
    if (cur) jobs.set(id, { ...cur, cancelError: `Could not pause: ${String(e)}` });
    publish();
  }
}

export async function resumeJob(id: string) {
  try {
    upsertJob(await api.resumeTransfer(id));
  } catch (e) {
    const cur = jobs.get(id);
    if (cur) jobs.set(id, { ...cur, cancelError: `Could not resume: ${String(e)}` });
    publish();
  }
}

let started = false;
export async function initTransfers() {
  if (started) return;
  started = true;
  await listen<Job>("transfer-update", (e) => upsertJob(e.payload));
  for (const j of await api.listTransfers()) upsertJob(j);
}

export async function clearFinished() {
  await api.clearTransfers();
  for (const [id, j] of jobs) {
    if (isFinished(j)) {
      jobs.delete(id);
      samples.delete(id);
      canceling.delete(id);
    }
  }
  publish();
}

export const isFinished = (j: Pick<Job, "status">) => j.status === "done" || j.status === "error" || j.status === "canceled";

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useTransfers(): JobView[] {
  return useSyncExternalStore(subscribe, () => snapshot);
}

/** Number of jobs running or waiting (not paused); re-renders only when the count changes. */
export function useActiveCount(): number {
  return useSyncExternalStore(subscribe, () => snapshot.filter((j) => !isFinished(j) && j.status !== "paused").length);
}

export function useJob(id: string | null): JobView | undefined {
  const all = useTransfers();
  return id ? all.find((j) => j.id === id) : undefined;
}
