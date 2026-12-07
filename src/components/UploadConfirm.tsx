import { useEffect } from "react";
import { Button } from "./ui";
import type { UploadPlan } from "../lib/api";
import { count } from "../lib/format";

/** Asked before an upload that would replace objects already in the bucket. */
export default function UploadConfirm({
  plan,
  target,
  busy,
  onReplace,
  onSkip,
  onCancel,
}: {
  plan: UploadPlan;
  /** Where the files go, e.g. "photos/2026/". */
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
  const more = plan.existingCount - plan.existing.length;
  const title =
    plan.existingCount === 1 ? "1 file already exists" : `${count(plan.existingCount, "file")} already exist`;

  return (
    <div
      className="animate-fade fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6"
      onMouseDown={(e) => e.target === e.currentTarget && !busy && onCancel()}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="upload-confirm-title"
        className="animate-enter w-full max-w-md rounded-2xl bg-surface p-6 shadow-[0_8px_24px_rgba(0,0,0,0.12)] ring-1 ring-line"
      >
        <h2 id="upload-confirm-title" className="text-base font-medium">
          {title}
        </h2>
        <p className="mt-1 text-sm text-fg-2">
          {all
            ? "Everything you're uploading"
            : `${plan.existingCount} of the ${count(plan.files, "file")} you're uploading`}{" "}
          {all || plan.existingCount === 1 ? "is" : "are"} already in <span className="font-mono text-fg">{target}</span>.
          Replace overwrites {plan.existingCount === 1 ? "it" : "them"}
          {all ? "" : "; Skip existing uploads only the new files"}
        </p>
        <ul className="mt-4 max-h-56 space-y-1 overflow-auto rounded-lg bg-sunken p-3 font-mono text-xs text-fg-2">
          {plan.existing.map((k) => (
            <li key={k} className="truncate" title={k}>
              {k}
            </li>
          ))}
          {more > 0 && <li className="text-fg-3">and {count(more, "more file")}</li>}
        </ul>
        <div className="mt-6 flex justify-end gap-2">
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
        </div>
      </div>
    </div>
  );
}
