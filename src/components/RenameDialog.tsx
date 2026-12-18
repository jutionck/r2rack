import { createPortal } from "react-dom";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button, DialogActions, Notice, inputClass } from "./ui";
import { api, errorMessage, type Job, type PlanSummary } from "../lib/api";
import { count, formatBytes } from "../lib/format";

/**
 * Rename a file or folder in place. R2 has no rename, so r2rack copies inside R2 and
 * retains the original for review. A folder with several files asks once more before starting.
 */
export default function RenameDialog({
  accountId,
  bucket,
  itemKey,
  onStarted,
  onCancel,
}: {
  accountId: string;
  bucket: string;
  /** Object key, or folder prefix ending in "/". */
  itemKey: string;
  onStarted: (job: Job) => void;
  onCancel: () => void;
}) {
  const folder = itemKey.endsWith("/");
  const oldName = itemKey.replace(/\/$/, "").split("/").pop() ?? "";
  const [name, setName] = useState(oldName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<PlanSummary | null>(null);
  const input = useRef<HTMLInputElement>(null);

  // Select the name without its extension, like a file manager.
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.focus();
    const dot = folder ? -1 : oldName.lastIndexOf(".");
    el.setSelectionRange(0, dot > 0 ? dot : oldName.length);
  }, [folder, oldName]);

  function cancel() {
    if (busy) return;
    if (plan) api.discardPlan(plan.id).catch(() => {});
    onCancel();
  }

  // Re-bound on every render so Escape always sees the current plan and busy state.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && cancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  async function start(p: PlanSummary) {
    onStarted(await api.startPlan(p.id, false));
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (plan) {
        await start(plan);
        return;
      }
      const p = await api.planRename(accountId, bucket, itemKey, name);
      if (p.files > 1) setPlan(p);
      else await start(p);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const unchanged = name.trim() === oldName || !name.trim();

  return createPortal(
    <div
      className="animate-fade fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6"
      onMouseDown={(e) => e.target === e.currentTarget && cancel()}
    >
      <form
        onSubmit={submit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="rename-title"
        className="animate-enter w-full max-w-md rounded-2xl bg-surface p-6 shadow-[0_8px_24px_rgba(0,0,0,0.12)] ring-1 ring-line"
      >
        <h2 id="rename-title" className="text-base font-medium">
          Rename {folder ? "folder" : "file"}
        </h2>
        <input
          ref={input}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (plan) {
              api.discardPlan(plan.id).catch(() => {});
              setPlan(null);
            }
          }}
          aria-label="New name"
          spellCheck={false}
          autoComplete="off"
          className={`${inputClass} mt-4 font-mono`}
        />
        {plan ? (
          <p className="mt-3 text-sm text-fg-2">
            R2 can't rename a folder directly, so r2rack copies its {count(plan.files, "file")} (
            {formatBytes(plan.bytes)}) inside R2. Review the copies before deleting the originals.
          </p>
        ) : (
          <p className="mt-2 text-xs text-fg-3">The original stays in R2 for you to review and delete.</p>
        )}
        {error && (
          <Notice tone="error" className="mt-3">
            {error}
          </Notice>
        )}
        <DialogActions className="mt-6">
          <Button type="button" variant="ghost" onClick={cancel} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy} disabled={unchanged}>
            {plan ? `Rename ${count(plan.files, "file")}` : "Rename"}
          </Button>
        </DialogActions>
      </form>
    </div>,
    document.body,
  );
}
