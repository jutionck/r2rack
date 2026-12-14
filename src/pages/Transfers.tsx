import { useState } from "react";
import { Link } from "react-router";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  ArrowRightLeft,
  ChevronRight,
  Copy,
  File,
  FileArchive,
  FolderDown,
  FolderOpen,
  Pause,
  PencilLine,
  Play,
  Tags,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import PageHeader from "../components/PageHeader";
import { AccountDot, Button, EmptyState, ProgressBar, cx, pageWidth } from "../components/ui";
import { type TransferMode, type TransferStatus } from "../lib/api";
import { count, formatBytes } from "../lib/format";
import { cancelJob, clearFinished, isFinished, pauseJob, resumeJob, useTransfers, type JobView } from "../lib/transfers";
import { useAccounts } from "../lib/useAccounts";

const STATUS: Record<TransferStatus, { label: string; dot: string }> = {
  queued: { label: "Queued", dot: "bg-fg-3/50" },
  paused: { label: "Paused", dot: "bg-fg-3/50" },
  listing: { label: "Listing files", dot: "bg-brand" },
  running: { label: "Downloading", dot: "bg-brand" },
  verifying: { label: "Checking the destination", dot: "bg-brand" },
  done: { label: "Done", dot: "bg-ok" },
  error: { label: "Failed", dot: "bg-danger" },
  canceled: { label: "Canceled", dot: "bg-fg-3/50" },
};

const MODE_ICON = {
  file: File,
  folder: FolderDown,
  zip: FileArchive,
  upload: Upload,
  copy: Copy,
  move: ArrowRightLeft,
  rename: PencilLine,
  delete: Trash2,
  metadata: Tags,
};
const RUNNING: Partial<Record<TransferMode, string>> = {
  upload: "Uploading",
  copy: "Copying",
  move: "Moving",
  rename: "Renaming",
  delete: "Deleting",
  metadata: "Updating",
};
/** Jobs that change objects where they are: no destination, no throughput. */
const IN_PLACE: TransferMode[] = ["delete", "metadata"];

function formatEta(seconds: number) {
  if (!isFinite(seconds) || seconds <= 0) return "";
  if (seconds < 60) return `${Math.ceil(seconds)} s left`;
  if (seconds < 3600) return `${Math.ceil(seconds / 60)} min left`;
  return `${(seconds / 3600).toFixed(1)} h left`;
}

const n = (v: number) => v.toLocaleString("en-US");

export default function Transfers() {
  const jobs = useTransfers();
  const { accounts } = useAccounts();
  const colors = Object.fromEntries(accounts.map((a) => [a.id, a.color]));
  const hasFinished = jobs.some(isFinished);
  const [clearing, setClearing] = useState(false);
  const clear = () => {
    setClearing(true);
    clearFinished().finally(() => setClearing(false));
  };

  return (
    <>
      <PageHeader
        title="Transfers"
        actions={
          hasFinished && (
            <Button loading={clearing} onClick={clear}>
              Clear finished
            </Button>
          )
        }
      />
      <section className={cx(pageWidth, "p-8")}>
        {jobs.length === 0 ? (
          <EmptyState title="No transfers yet">
            Select files or folders in{" "}
            <Link to="/browser" className="font-medium text-brand-ink hover:underline">
              Browser
            </Link>
            , then click Download. Transfers run in the background while the app is open
          </EmptyState>
        ) : (
          <ul className="card divide-y divide-line overflow-hidden">
            {jobs.map((j) => (
              <JobRow key={j.id} job={j} color={colors[j.accountId]} />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

function JobRow({ job, color }: { job: JobView; color?: string }) {
  const [showFailures, setShowFailures] = useState(false);
  const Icon = MODE_ICON[job.mode];
  const st = STATUS[job.status];
  const finished = isFinished(job);
  const ratio = job.bytesTotal ? job.bytesDone / job.bytesTotal : finished ? 1 : 0;
  const processed = job.filesDone + job.filesSkipped + job.filesFailed;
  const eta = job.speed > 0 ? formatEta((job.bytesTotal - job.bytesDone) / job.speed) : "";
  const tone = job.status === "error" ? "danger" : job.status === "done" ? "ok" : job.status === "canceled" || job.status === "paused" ? "idle" : "brand";

  return (
    <li className="px-5 py-4">
      <div className="flex items-start gap-3">
        <Icon size={16} className="mt-0.5 shrink-0 text-fg-3" />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-4">
            <p className="truncate text-base font-medium" title={job.label}>
              {job.label}
            </p>
            <span className="flex shrink-0 items-center gap-1.5 text-xs text-fg-2">
              <span className={cx("h-1.5 w-1.5 rounded-full", st.dot)} aria-hidden />
              {job.canceling ? "Canceling" : (job.status === "running" && RUNNING[job.mode]) || st.label}
            </span>
          </div>
          <p className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-fg-3">
            {color && <AccountDot color={color} />}
            <span className="shrink-0">{job.accountName}</span>
            {job.mode !== "upload" && !IN_PLACE.includes(job.mode) && (
              <>
                <span>·</span>
                <span className="shrink-0">{job.bucket}</span>
              </>
            )}
            <span>{IN_PLACE.includes(job.mode) ? "·" : "→"}</span>
            {job.target && job.target.accountId !== job.accountId && (
              <span className="shrink-0">{job.target.accountName} ·</span>
            )}
            <span className="truncate font-mono" title={job.dest}>
              {job.dest}
            </span>
          </p>

          {job.status !== "queued" && (
            <>
              <ProgressBar
                className="mt-3 max-w-md"
                value={ratio}
                tone={tone}
                indeterminate={job.status === "listing" || job.status === "verifying"}
              />
              <p className="mt-2 text-xs text-fg-2 tabular-nums">
                {[
                  `${formatBytes(job.bytesDone)} / ${formatBytes(job.bytesTotal)}`,
                  job.mode !== "file" &&
                    (job.status === "listing"
                      ? `${count(job.filesTotal, "file")} found`
                      : `${n(processed)} / ${count(job.filesTotal, "file")}`),
                  job.verified !== null && job.filesFailed === 0 && `${n(job.verified)} checked at the destination`,
                  job.filesSkipped > 0 &&
                    `${n(job.filesSkipped)} skipped, ${job.target ? "already at the destination" : "already up to date"}`,
                  !IN_PLACE.includes(job.mode) && job.status === "running" && job.speed > 0 && `${formatBytes(job.speed)}/s`,
                  !IN_PLACE.includes(job.mode) && job.status === "running" && eta,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </>
          )}

          {job.originalsRetained && job.status === "done" && (
            <p className="mt-2 text-xs text-fg-2">Copy complete. Review the destination before deleting the R2 originals.</p>
          )}
          {job.status === "paused" && (
            <p className="mt-2 text-xs text-fg-3">
              {job.mode === "zip" || job.mode === "file"
                ? "Resume starts this download again"
                : job.mode === "folder"
                  ? "Resume skips files that are already on your disk"
                  : "Resume continues with the files that aren't done yet"}
            </p>
          )}
          {job.error && <p className="mt-2 text-xs text-danger-ink">{job.error}</p>}
          {job.cancelError && <p className="mt-2 text-xs text-danger-ink">{job.cancelError}</p>}
          {job.failures.length > 0 && (
            <div className="mt-2">
              <button
                onClick={() => setShowFailures((v) => !v)}
                aria-expanded={showFailures}
                className="flex items-center gap-1 rounded text-xs text-fg-2 hover:text-fg"
              >
                <ChevronRight
                  size={14}
                  className={cx("transition-transform duration-150 ease-out", showFailures && "rotate-90")}
                />
                Failed files
              </button>
              {showFailures && (
                <ul className="animate-fade mt-2 max-h-40 space-y-1 overflow-auto rounded-lg bg-sunken p-3 font-mono text-xs text-fg-2 select-text">
                  {job.failures.map((f, i) => (
                    <li key={i} className="[overflow-wrap:anywhere]">
                      {f}
                    </li>
                  ))}
                  {job.filesFailed > job.failures.length && (
                    <li className="text-fg-3">and {n(job.filesFailed - job.failures.length)} more</li>
                  )}
                </ul>
              )}
            </div>
          )}
        </div>

        <div className="flex w-44 shrink-0 items-center justify-end gap-1">
          {job.resumable && !job.canceling && ["queued", "listing", "running"].includes(job.status) && (
            <Button size="sm" variant="ghost" icon={<Pause size={14} />} onClick={() => pauseJob(job.id)}>
              Pause
            </Button>
          )}
          {job.resumable && (job.status === "paused" || job.status === "error") && (
            <Button size="sm" icon={<Play size={14} />} onClick={() => resumeJob(job.id)}>
              {job.status === "paused" ? "Resume" : "Retry"}
            </Button>
          )}
          {!finished && (
            <Button
              size="sm"
              variant="ghost"
              icon={<X size={14} />}
              loading={job.canceling}
              onClick={() => cancelJob(job.id)}
            >
              {job.canceling ? "Canceling" : "Cancel"}
            </Button>
          )}
          {!job.target && (job.status === "done" || (job.status === "error" && job.mode === "folder")) && (
            <Button size="sm" variant="ghost" icon={<FolderOpen size={14} />} onClick={() => revealItemInDir(job.dest)}>
              Show
            </Button>
          )}
        </div>
      </div>
    </li>
  );
}
