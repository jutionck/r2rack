import { createPortal } from "react-dom";
import { useEffect } from "react";
import { Button, DialogActions } from "./ui";
import type { PlanSummary } from "../lib/api";
import { count, formatBytes } from "../lib/format";

/**
 * Asked before a move from a server into R2: says how much will be deleted from the
 * server, and when files already exist at the destination, whether to replace them.
 */
export default function ServerMoveConfirm({
  plan,
  server,
  target,
  busy,
  onMove,
  onCancel,
}: {
  plan: PlanSummary;
  /** Server name. */
  server: string;
  /** Where the files go, e.g. "backups/site/". */
  target: string;
  busy: boolean;
  /** `replace` is false for Skip existing. */
  onMove: (replace: boolean) => void;
  onCancel: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onCancel]);

  const conflicts = plan.existingCount;
  const all = conflicts === plan.files;
  const moved = conflicts > 0 ? plan.files - conflicts : plan.files;

  return createPortal(
    <div
      className="animate-fade fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6"
      onMouseDown={(e) => e.target === e.currentTarget && !busy && onCancel()}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="server-move-title"
        className="animate-enter w-full max-w-md rounded-2xl bg-surface p-6 shadow-[0_8px_24px_rgba(0,0,0,0.12)] ring-1 ring-line"
      >
        <h2 id="server-move-title" className="text-base font-medium">
          Move {count(plan.files, "file")} from {server}?
        </h2>
        <p className="mt-1 text-sm text-fg-2">
          {count(plan.files, "file")}, {formatBytes(plan.bytes)} in total, will be uploaded to{" "}
          <span className="font-mono text-fg">{target}</span>. Each file is deleted from {server} after its upload succeeds, and
          folders left empty are removed. Links stay on the server
        </p>
        {conflicts > 0 && (
          <p className="mt-3 text-sm text-fg-2">
            {all ? "All of them already exist" : `${count(conflicts, "file")} already ${conflicts === 1 ? "exists" : "exist"}`} at the
            destination. Replace overwrites them and deletes them from the server too; Skip existing leaves those files on the
            server{all ? "" : ` and moves the other ${count(moved, "file")}`}
          </p>
        )}
        {plan.rejectedCount > 0 && (
          <p className="mt-3 text-sm text-fg-2">
            {count(plan.rejectedCount, "file")} can't be moved and will stay: {plan.rejected[0]}
          </p>
        )}
        <DialogActions className="mt-6">
          <Button variant="ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          {conflicts > 0 && !all && (
            <Button onClick={() => onMove(false)} disabled={busy}>
              Skip existing
            </Button>
          )}
          <Button variant="danger" onClick={() => onMove(true)} loading={busy}>
            {conflicts > 0 ? "Replace and move" : "Move"}
          </Button>
        </DialogActions>
      </div>
    </div>,
    document.body,
  );
}
