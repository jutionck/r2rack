import { createPortal } from "react-dom";
import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Download, X } from "lucide-react";
import Preview, { kindOf } from "./Preview";
import { Spinner, cx } from "./ui";
import { api, errorMessage } from "../lib/api";
import { downloadFile, downloadServerFile } from "../lib/download";
import { formatBytes } from "../lib/format";

export interface LookItem {
  key: string;
  name: string;
  size: number;
}

/**
 * Full-window preview of the files in the current list. Arrow keys (or the side
 * buttons) move between them; Escape or Space closes. Each file shown costs one
 * HEAD and one signed link (both Class B); nothing is listed.
 */
export default function QuickLook({
  accountId,
  bucket,
  items,
  index,
  onIndex,
  onClose,
  serverId,
}: {
  /** Show files from one of your servers; item keys are then paths. */
  serverId?: string;
  accountId: string;
  bucket: string;
  items: LookItem[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
}) {
  const item = items[index];
  const [contentType, setContentType] = useState<{ key: string; type: string | null } | null>(null);
  const [note, setNote] = useState<string | null>(null);

  // The extension usually decides the preview; the Content-Type settles the rest.
  useEffect(() => {
    let live = true;
    (serverId ? api.serverFileInfo(serverId, item.key) : api.headObject(accountId, bucket, item.key))
      .then((m) => live && setContentType({ key: item.key, type: m.contentType }))
      .catch(() => live && setContentType({ key: item.key, type: null }));
    return () => {
      live = false;
    };
  }, [accountId, bucket, item.key, serverId]);

  const known = contentType?.key === item.key;
  const fromName = kindOf(item.name, null);
  const kind = known ? kindOf(item.name, contentType.type) : fromName;
  const waiting = !known && fromName === "none";

  const go = (step: number) => {
    const next = index + step;
    if (next >= 0 && next < items.length) onIndex(next);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const media = e.target instanceof HTMLVideoElement || e.target instanceof HTMLAudioElement;
      if (e.key === "Escape" || (e.key === " " && !media)) onClose();
      else if (e.key === "ArrowRight" || e.key === "ArrowDown") go(1);
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp") go(-1);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    // Capture, so the list underneath doesn't also react (e.g. Escape closing the panel).
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  async function download() {
    try {
      const job = serverId
        ? await downloadServerFile(serverId, item.key, item.name)
        : await downloadFile(accountId, bucket, item.key, item.name);
      if (job) setNote(`Added to Transfers: ${job.label}`);
    } catch (e) {
      setNote(errorMessage(e));
    }
  }

  const side =
    "absolute top-1/2 z-10 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/10 text-white/80 " +
    "transition-colors duration-150 ease-out hover:bg-white/20 hover:text-white disabled:pointer-events-none disabled:opacity-0";

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Preview of ${item.name}`}
      className="animate-fade fixed inset-0 z-50 flex flex-col bg-black/95 backdrop-blur-md"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="flex h-12 shrink-0 items-center gap-3 pr-2 pl-5 text-white">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={item.key}>
            {item.name}
          </p>
          <p className="truncate text-xs text-white/60 tabular-nums">
            {[
              items.length > 1 && `${(index + 1).toLocaleString("en-US")} of ${items.length.toLocaleString("en-US")}`,
              formatBytes(item.size),
              known && contentType.type,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        {note && <p className="hidden truncate text-xs text-white/70 md:block">{note}</p>}
        <button
          onClick={download}
          title="Download"
          aria-label="Download"
          className="flex h-8 w-8 items-center justify-center rounded-md text-white/80 hover:bg-white/10 hover:text-white"
        >
          <Download size={16} />
        </button>
        <button
          onClick={onClose}
          title="Close (Esc)"
          aria-label="Close"
          className="flex h-8 w-8 items-center justify-center rounded-md text-white/80 hover:bg-white/10 hover:text-white"
        >
          <X size={18} />
        </button>
      </div>

      <div className="relative flex min-h-0 flex-1 items-center justify-center px-16 pb-8" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        <button className={cx(side, "left-4")} onClick={() => go(-1)} disabled={index === 0} aria-label="Previous file">
          <ChevronLeft size={20} />
        </button>
        {waiting ? (
          <Spinner />
        ) : (
          <Preview key={item.key} kind={kind} serverId={serverId} accountId={accountId} bucket={bucket} objectKey={item.key} name={item.name} large />
        )}
        <button className={cx(side, "right-4")} onClick={() => go(1)} disabled={index === items.length - 1} aria-label="Next file">
          <ChevronRight size={20} />
        </button>
      </div>
    </div>,
    document.body,
  );
}
