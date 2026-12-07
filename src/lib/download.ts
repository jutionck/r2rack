// Ask for a destination, then enqueue a download job.
import { open, save } from "@tauri-apps/plugin-dialog";
import { api, type Job } from "./api";
import { upsertJob } from "./transfers";

export async function downloadFile(
  accountId: string,
  bucket: string,
  key: string,
  name: string,
): Promise<Job | null> {
  const dest = await save({ defaultPath: name, title: "Simpan file" });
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
  let dest: string | null;
  if (mode === "folder") {
    const picked = await open({ directory: true, title: "Pilih folder tujuan" });
    dest = typeof picked === "string" ? picked : null;
  } else {
    dest = await save({
      defaultPath: `${d.zipName}.zip`,
      title: "Simpan sebagai ZIP",
      filters: [{ name: "ZIP", extensions: ["zip"] }],
    });
  }
  if (!dest) return null;
  const { zipName: _, ...rest } = d;
  const job = await api.enqueueDownload({ ...rest, mode, dest });
  upsertJob(job);
  return job;
}
