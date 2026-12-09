import { Suspense, lazy, useEffect, useState } from "react";
import { CircleCheck, Download, Sparkles, X } from "lucide-react";
import { Button } from "./ui";
import { formatBytes } from "../lib/format";
import { isFinished, useTransfers } from "../lib/transfers";
import {
  dismissUpdate,
  installUpdate,
  justUpdated,
  useUpdateBanner,
} from "../lib/updates";

/**
 * Strip above the page: a new version is out (install restarts the app), or the app was
 * just updated (once, with a link to what changed).
 */
// The markdown renderer is large; load it only when the notes are opened.
const WhatsNew = lazy(() => import("./WhatsNew"));

export default function UpdateBanner() {
  const s = useUpdateBanner();
  const running = useTransfers().filter((j) => !isFinished(j)).length;
  const [updated, setUpdated] = useState<string | null>(null);
  const [notesFor, setNotesFor] = useState<string | null>(null);

  useEffect(() => {
    justUpdated.then(setUpdated);
  }, []);

  const notes = notesFor && (
    <Suspense fallback={null}>
      <WhatsNew
        version={notesFor}
        onClose={() => setNotesFor(null)}
        action={
          s?.status === "available" && s.version === notesFor ? (
            <Button
              variant="primary"
              onClick={() => {
                setNotesFor(null);
                installUpdate();
              }}
            >
              Install and restart
            </Button>
          ) : undefined
        }
      />
    </Suspense>
  );

  if (s && (s.status === "available" || s.status === "installing")) {
    return (
      <>
        <div
          role="status"
          className="animate-fade flex h-10 shrink-0 items-center gap-2 border-b border-line bg-surface px-8 text-xs"
        >
          <Download size={14} className="shrink-0 text-brand-ink" />
          <span className="shrink-0 font-medium whitespace-nowrap">
            r2rack {s.version} is available
          </span>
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
                icon={<Sparkles size={14} />}
                onClick={() => setNotesFor(s.version)}
              >
                What's new
              </Button>
              <Button size="sm" onClick={installUpdate}>
                Install and restart
              </Button>
              <button
                onClick={dismissUpdate}
                aria-label="Later"
                className="rounded p-0.5 text-fg-3 hover:text-fg"
              >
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
        {notes}
      </>
    );
  }

  if (updated) {
    return (
      <>
        <div
          role="status"
          className="animate-fade flex h-10 shrink-0 items-center gap-2 border-b border-line bg-surface px-8 text-xs"
        >
          <CircleCheck size={14} className="shrink-0 text-ok-ink" />
          <span className="min-w-0 flex-1 truncate font-medium">
            r2rack was updated to {updated}
          </span>
          <Button
            size="sm"
            variant="ghost"
            icon={<Sparkles size={14} />}
            onClick={() => setNotesFor(updated)}
          >
            What's new
          </Button>
          <button
            onClick={() => setUpdated(null)}
            aria-label="Close"
            className="rounded p-0.5 text-fg-3 hover:text-fg"
          >
            <X size={14} />
          </button>
        </div>
        {notes}
      </>
    );
  }

  return notes || null;
}
