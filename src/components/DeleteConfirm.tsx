import { createPortal } from "react-dom";
import { useEffect } from "react";
import { Button, DialogActions } from "./ui";
import type { PlanSummary } from "../lib/api";
import { count, formatBytes } from "../lib/format";

const SHOWN = 8;

/** Asked before anything is deleted. Shows what goes and how much, and that it can't be undone. */
export default function DeleteConfirm({
  plan,
  names,
  where,
  busy,
  onDelete,
  onCancel,
}: {
  plan: PlanSummary;
  /** Names of the selected items (folders end with "/"). */
  names: string[];
  /** Folder they're in, e.g. "photos/2026/". */
  where: string;
  busy: boolean;
  onDelete: () => void;
  onCancel: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onCancel]);

  const title = names.length === 1 ? `Delete ${names[0].replace(/\/$/, "")}?` : `Delete ${count(names.length, "item")}?`;
  const what =
    plan.files === 0
      ? "Only empty folders are selected"
      : `${count(plan.files, "file")}, ${formatBytes(plan.bytes)} in total, will be deleted from`;

  return createPortal(
    <div
      className="animate-fade fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6"
      onMouseDown={(e) => e.target === e.currentTarget && !busy && onCancel()}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="delete-title"
        className="animate-enter w-full max-w-md rounded-2xl bg-surface p-6 shadow-[0_8px_24px_rgba(0,0,0,0.12)] ring-1 ring-line"
      >
        <h2 id="delete-title" className="truncate text-base font-medium" title={title}>
          {title}
        </h2>
        <p className="mt-1 text-sm text-fg-2">
          {what}
          {plan.files > 0 && (
            <>
              {" "}
              <span className="font-mono text-fg">{where}</span>
            </>
          )}
          . This can't be undone
        </p>
        {names.length > 1 && (
          <ul className="mt-4 max-h-56 space-y-1 overflow-auto rounded-lg bg-sunken p-3 font-mono text-xs text-fg-2">
            {names.slice(0, SHOWN).map((n) => (
              <li key={n} className="truncate" title={n}>
                {n}
              </li>
            ))}
            {names.length > SHOWN && <li className="text-fg-3">and {count(names.length - SHOWN, "more item")}</li>}
          </ul>
        )}
        <DialogActions className="mt-6">
          <Button variant="ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          <Button variant="danger" onClick={onDelete} loading={busy}>
            Delete
          </Button>
        </DialogActions>
      </div>
    </div>,
    document.body,
  );
}
