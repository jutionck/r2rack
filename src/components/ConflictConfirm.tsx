import { createPortal } from "react-dom";
import { useEffect } from "react";
import { Button, DialogActions } from "./ui";
import type { PlanSummary } from "../lib/api";
import { count } from "../lib/format";

export type WriteVerb = "upload" | "copy" | "move";

const ING: Record<WriteVerb, string> = { upload: "uploading", copy: "copying", move: "moving" };

/** Asked before an upload, copy or move that would replace objects already at the target. */
export default function ConflictConfirm({
  plan,
  verb,
  target,
  busy,
  onReplace,
  onSkip,
  onCancel,
}: {
  plan: PlanSummary;
  verb: WriteVerb;
  /** Where the items go, e.g. "photos/2026/". */
  target: string;
  busy: boolean;
  onReplace: () => void;
  onSkip: () => void;
  onCancel: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onCancel]);

  const all = plan.existingCount === plan.files;
  const one = plan.existingCount === 1;
  const more = plan.existingCount - plan.existing.length;
  const title = one ? "1 file already exists" : `${count(plan.existingCount, "file")} already exist`;

  return createPortal(
    <div
      className="animate-fade fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6"
      onMouseDown={(e) => e.target === e.currentTarget && !busy && onCancel()}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="conflict-title"
        className="animate-enter w-full max-w-md rounded-2xl bg-surface p-6 shadow-[0_8px_24px_rgba(0,0,0,0.12)] ring-1 ring-line"
      >
        <h2 id="conflict-title" className="text-base font-medium">
          {title}
        </h2>
        <p className="mt-1 text-sm text-fg-2">
          {all
            ? `Everything you're ${ING[verb]}`
            : `${plan.existingCount} of the ${count(plan.files, "file")} you're ${ING[verb]}`}{" "}
          {all || one ? "is" : "are"} already in <span className="font-mono text-fg">{target}</span>. Replace
          overwrites {one ? "it" : "them"}
          {all ? "" : `; Skip existing ${verb}s only the new files`}
          {verb === "move" && !all ? ", and the originals of skipped files stay where they are" : ""}
        </p>
        <ul className="mt-4 max-h-56 space-y-1 overflow-auto rounded-lg bg-sunken p-3 font-mono text-xs text-fg-2">
          {plan.existing.map((k) => (
            <li key={k} className="truncate" title={k}>
              {k}
            </li>
          ))}
          {more > 0 && <li className="text-fg-3">and {count(more, "more file")}</li>}
        </ul>
        <DialogActions className="mt-6">
          <Button variant="ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          {!all && (
            <Button onClick={onSkip} disabled={busy}>
              Skip existing
            </Button>
          )}
          <Button variant="danger" onClick={onReplace} loading={busy}>
            Replace
          </Button>
        </DialogActions>
      </div>
    </div>,
    document.body,
  );
}
