// Ask for a destination, then enqueue a download job.
import { api, type Job } from "./api";
import { upsertJob } from "./transfers";

export async function downloadFile(
  accountId: string,
  bucket: string,
  key: string,
  name: string,
): Promise<Job | null> {
  const dest = await api.pickDestination("file", name);
  if (!dest) return null;
  const parent = key.slice(0, key.length - name.length);
  const job = await api.enqueueDownload({
    accountId,
    bucket,
    mode: "file",
    basePrefix: parent,
    selections: [key],
    wrap: null,
    dest,
    label: name,
  });
  upsertJob(job);
  return job;
}

export interface BulkDownload {
  accountId: string;
  bucket: string;
  basePrefix: string;
  selections: string[];
  wrap: string | null;
  label: string;
  /** Suggested ZIP file name (without extension). */
  zipName: string;
}

export async function downloadBulk(mode: "folder" | "zip", d: BulkDownload): Promise<Job | null> {
  const dest = await api.pickDestination(mode, mode === "zip" ? `${d.zipName}.zip` : undefined);
  if (!dest) return null;
  const { zipName: _, ...rest } = d;
  const job = await api.enqueueDownload({ ...rest, mode, dest });
  upsertJob(job);
  return job;
}
