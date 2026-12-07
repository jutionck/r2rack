// Global transfer store, fed by `transfer-update` events from Rust.
import { useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, type Job } from "./api";

export interface JobView extends Job {
  /** Smoothed bytes/second while running. */
  speed: number;
}

const jobs = new Map<string, JobView>();
const samples = new Map<string, { t: number; bytes: number }>();
let snapshot: JobView[] = [];
const listeners = new Set<() => void>();

function publish() {
  snapshot = [...jobs.values()].sort((a, b) => b.createdAt - a.createdAt);
  listeners.forEach((l) => l());
}

export function upsertJob(job: Job) {
  const now = performance.now();
  const prev = jobs.get(job.id);
  const sample = samples.get(job.id);
  let speed = prev?.speed ?? 0;
  if (job.status === "running" && sample && now > sample.t) {
    const inst = ((job.bytesDone - sample.bytes) / (now - sample.t)) * 1000;
    speed = speed ? speed * 0.7 + Math.max(0, inst) * 0.3 : Math.max(0, inst);
  } else if (job.status !== "running") {
    speed = 0;
  }
  samples.set(job.id, { t: now, bytes: job.bytesDone });
  jobs.set(job.id, { ...job, speed });
  publish();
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
    }
  }
  publish();
}

export const isFinished = (j: Job) => j.status === "done" || j.status === "error" || j.status === "canceled";

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useTransfers(): JobView[] {
  return useSyncExternalStore(subscribe, () => snapshot);
}

export function useJob(id: string | null): JobView | undefined {
  const all = useTransfers();
  return id ? all.find((j) => j.id === id) : undefined;
}
