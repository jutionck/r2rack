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

/** One file from a server, saved where the user picks. */
export async function downloadServerFile(serverId: string, path: string, name: string): Promise<Job | null> {
  const dest = await api.pickDestination("file", name);
  if (!dest) return null;
  const job = await api.enqueueServerDownload({
    serverId,
    mode: "file",
    base: path.slice(0, path.length - name.length),
    selections: [path],
    wrap: null,
    dest,
    label: name,
  });
  upsertJob(job);
  return job;
}

/** Files and folders from a server into a folder the user picks, kept as folders. */
export async function downloadServerBulk(d: {
  serverId: string;
  base: string;
  selections: string[];
  wrap: string | null;
  label: string;
}): Promise<Job | null> {
  const dest = await api.pickDestination("folder");
  if (!dest) return null;
  const job = await api.enqueueServerDownload({ ...d, mode: "folder", dest });
  upsertJob(job);
  return job;
}
