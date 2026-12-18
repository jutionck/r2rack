import { createPortal } from "react-dom";
// Create a bucket, and empty or delete one. Emptying runs as a normal delete job in
// Transfers; deleting the bucket happens at the end of that job.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { AccountDot, Button, DialogActions, Notice, Spinner, inputClass } from "./ui";
import { api, errorMessage, type Account, type Job, type PlanSummary } from "../lib/api";
import { count, formatBytes } from "../lib/format";

/** Mirrors `buckets::check_name` in Rust, so the hint shows while typing. */
export function bucketNameError(name: string): string | null {
  if (name.length < 3 || name.length > 63) return "3 to 63 characters";
  if (!/^[a-z0-9-]+$/.test(name)) return "Only lowercase letters, numbers and hyphens";
  if (!/^[a-z0-9].*[a-z0-9]$/.test(name)) return "Starts and ends with a letter or number";
  return null;
}

function useEscape(onEscape: () => void) {
  // Re-bound on every render so Escape always sees the current state.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onEscape();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
}

function Modal({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  return createPortal(
    <div
      className="animate-fade fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      {children}
    </div>,
    document.body,
  );
}

const panel = "animate-enter w-full max-w-md rounded-2xl bg-surface p-6 shadow-[0_8px_24px_rgba(0,0,0,0.12)] ring-1 ring-line";

export function NewBucketDialog({
  account,
  onCreated,
  onCancel,
}: {
  account: Account;
  onCreated: (name: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const close = () => !busy && onCancel();
  useEscape(close);

  const hint = name ? bucketNameError(name) : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.createBucket(account.id, name);
      onCreated(name);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <Modal onClose={close}>
      <form onSubmit={submit} role="dialog" aria-modal="true" aria-labelledby="new-bucket-title" className={panel}>
        <h2 id="new-bucket-title" className="text-base font-medium">
          New bucket
        </h2>
        <p className="mt-1 flex items-center gap-2 text-sm text-fg-2">
          <AccountDot color={account.color} />
          In {account.name}
        </p>
        <input
          ref={input}
          value={name}
          onChange={(e) => {
            setName(e.target.value.toLowerCase());
            setError(null);
          }}
          aria-label="Bucket name"
          placeholder="photos-2026"
          spellCheck={false}
          autoComplete="off"
          className={`${inputClass} mt-4 font-mono`}
        />
        <p className={`mt-1 text-xs ${hint ? "text-danger-ink" : "text-fg-3"}`}>
          {hint ?? "Lowercase letters, numbers and hyphens. Can't be renamed later"}
        </p>
        {error && (
          <Notice tone="error" className="mt-3">
            {error}
          </Notice>
        )}
        <DialogActions className="mt-6">
          <Button type="button" variant="ghost" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!name || !!hint}>
            Create bucket
          </Button>
        </DialogActions>
      </form>
    </Modal>
  );
}

/**
 * Lists the bucket, says how much goes, and asks. Deleting asks for the bucket name,
 * like the Cloudflare dashboard does.
 */
export function BucketConfirm({
  account,
  bucket,
  mode,
  onStarted,
  onCancel,
}: {
  account: Account;
  bucket: string;
  mode: "empty" | "delete";
  onStarted: (job: Job) => void;
  onCancel: () => void;
}) {
  const [plan, setPlan] = useState<PlanSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const planRef = useRef<PlanSummary | null>(null);

  useEffect(() => {
    let live = true;
    api
      .planEmptyBucket(account.id, bucket, mode === "delete")
      .then((p) => {
        planRef.current = p;
        if (live) setPlan(p);
        else api.discardPlan(p.id).catch(() => {});
      })
      .catch((e) => live && setError(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [account.id, bucket, mode]);

  function close() {
    if (busy) return;
    if (planRef.current) api.discardPlan(planRef.current.id).catch(() => {});
    onCancel();
  }
  useEscape(close);

  async function go() {
    if (!plan) return;
    setBusy(true);
    try {
      onStarted(await api.startPlan(plan.id, false));
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  const deleting = mode === "delete";
  const ready = plan && (!deleting || typed === bucket);
  const title = deleting ? `Delete bucket ${bucket}?` : `Empty bucket ${bucket}?`;

  return (
    <Modal onClose={close}>
      <div role="alertdialog" aria-modal="true" aria-labelledby="bucket-title" className={panel}>
        <h2 id="bucket-title" className="truncate text-base font-medium" title={title}>
          {title}
        </h2>
        <p className="mt-1 flex items-center gap-2 text-sm text-fg-2">
          <AccountDot color={account.color} />
          {account.name}
        </p>

        <div className="mt-4 text-sm text-fg-2">
          {!plan && !error && <Spinner label="Listing files" />}
          {plan &&
            (plan.files === 0 ? (
              <p>{deleting ? "The bucket is empty. It will be deleted" : "The bucket is empty"}</p>
            ) : (
              <p>
                {count(plan.files, "file")}, {formatBytes(plan.bytes)} in total, will be deleted
                {deleting ? ", then the bucket itself" : ". The bucket stays"}. This can't be undone
              </p>
            ))}
        </div>

        {plan && deleting && (
          <label className="mt-4 block">
            <span className="text-xs font-medium text-fg-2">
              Type <span className="font-mono text-fg">{bucket}</span> to confirm
            </span>
            <input
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              spellCheck={false}
              autoComplete="off"
              autoFocus
              className={`${inputClass} mt-1 font-mono`}
            />
          </label>
        )}
        {plan && plan.files > 0 && (
          <p className="mt-3 text-xs text-fg-3">Deleting is free on R2. It runs in Transfers and can be paused</p>
        )}
        {error && (
          <Notice tone="error" className="mt-3">
            {error}
          </Notice>
        )}

        <DialogActions className="mt-6">
          <Button variant="ghost" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button variant="danger" onClick={go} loading={busy} disabled={!ready}>
            {deleting ? "Delete bucket" : `Delete ${count(plan?.files ?? 0, "file")}`}
          </Button>
        </DialogActions>
      </div>
    </Modal>
  );
}
