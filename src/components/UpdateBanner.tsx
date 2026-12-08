import { openUrl } from "@tauri-apps/plugin-opener";
import { ArrowUpRight, Download, X } from "lucide-react";
import { Button } from "./ui";
import { formatBytes } from "../lib/format";
import { REPO_URL } from "../lib/project";
import { isFinished, useTransfers } from "../lib/transfers";
import { dismissUpdate, installUpdate, useUpdateBanner } from "../lib/updates";

/** Strip above the page when a new version is out. Installing restarts the app. */
export default function UpdateBanner() {
  const s = useUpdateBanner();
  const running = useTransfers().filter((j) => !isFinished(j)).length;
  if (!s || (s.status !== "available" && s.status !== "installing")) return null;

  return (
    <div
      role="status"
      className="animate-fade flex h-10 shrink-0 items-center gap-2 border-b border-line bg-surface px-8 text-xs"
    >
      <Download size={14} className="shrink-0 text-brand-ink" />
      <span className="shrink-0 font-medium whitespace-nowrap">r2rack {s.version} is available</span>
      <span className="min-w-0 flex-1 truncate text-fg-3">
        {s.status === "installing"
          ? s.total
            ? `Downloading ${formatBytes(s.done)} of ${formatBytes(s.total)}. The app restarts when it's done`
            : "Downloading. The app restarts when it's done"
          : running > 0
            ? `Installing restarts the app and cancels ${running === 1 ? "the running transfer" : `${running} running transfers`}`
            : "Installing restarts the app"}
      </span>
      {s.status === "available" && (
        <>
          <Button
            size="sm"
            variant="ghost"
            icon={<ArrowUpRight size={14} />}
            onClick={() => openUrl(`${REPO_URL}/releases/tag/v${s.version}`)}
          >
            What's new
          </Button>
          <Button size="sm" onClick={installUpdate}>
            Install and restart
          </Button>
          <button onClick={dismissUpdate} aria-label="Later" className="rounded p-0.5 text-fg-3 hover:text-fg">
            <X size={14} />
          </button>
        </>
      )}
      {s.status === "installing" && (
        <Button size="sm" loading disabled>
          Installing
        </Button>
      )}
    </div>
  );
}
