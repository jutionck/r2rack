import { useState } from "react";
import { Link } from "react-router";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { ChevronDown, File, FileArchive, FolderDown, FolderOpen, X } from "lucide-react";
import PageHeader from "../components/PageHeader";
import { api, type TransferStatus } from "../lib/api";
import { formatBytes } from "../lib/format";
import { clearFinished, isFinished, useTransfers, type JobView } from "../lib/transfers";

const STATUS: Record<TransferStatus, { label: string; cls: string }> = {
  queued: { label: "Menunggu", cls: "bg-neutral-100 text-neutral-600" },
  listing: { label: "Mendata file", cls: "bg-blue-50 text-blue-700" },
  running: { label: "Mengunduh", cls: "bg-orange-50 text-orange-700" },
  done: { label: "Selesai", cls: "bg-emerald-50 text-emerald-700" },
  error: { label: "Gagal", cls: "bg-red-50 text-red-700" },
  canceled: { label: "Dibatalkan", cls: "bg-neutral-100 text-neutral-500" },
};

const MODE_ICON = { file: File, folder: FolderDown, zip: FileArchive };

function formatEta(seconds: number) {
  if (!isFinite(seconds) || seconds <= 0) return "";
  if (seconds < 60) return `${Math.ceil(seconds)} dtk lagi`;
  if (seconds < 3600) return `${Math.ceil(seconds / 60)} mnt lagi`;
  return `${(seconds / 3600).toFixed(1)} jam lagi`;
}

export default function Transfers() {
  const jobs = useTransfers();
  const hasFinished = jobs.some(isFinished);

  return (
    <>
      <PageHeader
        title="Transfers"
        description="Antrian download. Berjalan di latar belakang selama aplikasi terbuka."
        actions={
          hasFinished && (
            <button
              onClick={clearFinished}
              className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm hover:bg-neutral-50"
            >
              Bersihkan yang selesai
            </button>
          )
        }
      />
      <section className="p-8">
        {jobs.length === 0 ? (
          <div className="rounded-lg border border-dashed border-neutral-300 p-10 text-center text-sm text-neutral-500">
            Belum ada transfer. Pilih file atau folder di{" "}
            <Link to="/browser" className="font-medium text-neutral-900 underline underline-offset-2">
              Browser
            </Link>{" "}
            lalu klik Download.
          </div>
        ) : (
          <ul className="divide-y divide-neutral-200 overflow-hidden rounded-lg border border-neutral-200 bg-white">
            {jobs.map((j) => (
              <JobRow key={j.id} job={j} />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

function JobRow({ job }: { job: JobView }) {
  const [showFailures, setShowFailures] = useState(false);
  const Icon = MODE_ICON[job.mode];
  const st = STATUS[job.status];
  const finished = isFinished(job);
  const pct = job.bytesTotal ? Math.min(100, (job.bytesDone / job.bytesTotal) * 100) : finished ? 100 : 0;
  const filesProcessed = job.filesDone + job.filesSkipped + job.filesFailed;
  const eta = job.speed > 0 ? formatEta((job.bytesTotal - job.bytesDone) / job.speed) : "";

  return (
    <li className="px-5 py-4">
      <div className="flex items-start gap-3">
        <Icon size={18} className="mt-0.5 shrink-0 text-neutral-400" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="truncate text-sm font-medium">{job.label}</p>
            <span className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${st.cls}`}>{st.label}</span>
          </div>
          <p className="mt-0.5 truncate text-xs text-neutral-500" title={job.dest}>
            {job.accountName} · {job.bucket} → {job.dest}
          </p>

          {job.status !== "queued" && (
            <>
              <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-neutral-100">
                <div
                  className={`h-full transition-[width] ${
                    job.status === "error" ? "bg-red-400" : job.status === "done" ? "bg-emerald-500" : "bg-brand"
                  } ${job.status === "listing" ? "animate-pulse" : ""}`}
                  style={{ width: `${job.status === "listing" ? 100 : pct}%`, opacity: job.status === "listing" ? 0.3 : 1 }}
                />
              </div>
              <p className="mt-1.5 flex flex-wrap gap-x-3 text-xs text-neutral-500 tabular-nums">
                <span>
                  {formatBytes(job.bytesDone)} / {formatBytes(job.bytesTotal)}
                </span>
                {job.mode !== "file" && (
                  <span>
                    {filesProcessed.toLocaleString("id-ID")} / {job.filesTotal.toLocaleString("id-ID")} file
                    {job.status === "listing" && " ditemukan"}
                  </span>
                )}
                {job.filesSkipped > 0 && <span>{job.filesSkipped.toLocaleString("id-ID")} dilewati (sudah sama)</span>}
                {job.status === "running" && job.speed > 0 && (
                  <span>
                    {formatBytes(job.speed)}/s {eta && `· ${eta}`}
                  </span>
                )}
              </p>
            </>
          )}

          {job.error && <p className="mt-2 text-xs text-red-700">{job.error}</p>}
          {job.failures.length > 0 && (
            <div className="mt-1">
              <button
                onClick={() => setShowFailures((v) => !v)}
                className="flex items-center gap-1 text-xs text-neutral-600 hover:text-neutral-900"
              >
                <ChevronDown size={12} className={showFailures ? "" : "-rotate-90"} />
                Lihat file yang gagal
              </button>
              {showFailures && (
                <ul className="mt-1 max-h-40 overflow-auto rounded bg-neutral-50 p-2 font-mono text-[11px] text-neutral-700 select-text">
                  {job.failures.map((f, i) => (
                    <li key={i} className="break-all">
                      {f}
                    </li>
                  ))}
                  {job.filesFailed > job.failures.length && (
                    <li className="text-neutral-500">…dan {job.filesFailed - job.failures.length} lainnya</li>
                  )}
                </ul>
              )}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {!finished && (
            <button
              onClick={() => api.cancelTransfer(job.id)}
              title="Batalkan"
              className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-neutral-600 hover:bg-neutral-100"
            >
              <X size={13} /> Batal
            </button>
          )}
          {(job.status === "done" || (job.status === "error" && job.mode === "folder")) && (
            <button
              onClick={() => revealItemInDir(job.dest)}
              title="Tampilkan di Finder / Explorer"
              className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-neutral-600 hover:bg-neutral-100"
            >
              <FolderOpen size={13} /> Tampilkan
            </button>
          )}
        </div>
      </div>
    </li>
  );
}
