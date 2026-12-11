import { createPortal } from "react-dom";
import { useEffect, useState, type FormEvent } from "react";
import { Plus, X } from "lucide-react";
import { Button, IconButton, Notice, Spinner, inputClass } from "./ui";
import { api, errorMessage, type Job, type MetaChanges, type ObjectMeta, type PlanSummary } from "../lib/api";
import { count, formatBytes } from "../lib/format";

type HeaderField = "contentType" | "cacheControl" | "contentDisposition" | "contentEncoding" | "contentLanguage";

const FIELDS: { key: HeaderField; label: string; placeholder: string }[] = [
  { key: "contentType", label: "Content-Type", placeholder: "text/html; charset=utf-8" },
  { key: "cacheControl", label: "Cache-Control", placeholder: "public, max-age=3600" },
  { key: "contentDisposition", label: "Content-Disposition", placeholder: 'attachment; filename="report.pdf"' },
  { key: "contentEncoding", label: "Content-Encoding", placeholder: "gzip" },
  { key: "contentLanguage", label: "Content-Language", placeholder: "en" },
];

const CACHE_PRESETS = [
  { label: "1 year, immutable", value: "public, max-age=31536000, immutable" },
  { label: "1 day", value: "public, max-age=86400" },
  { label: "1 hour", value: "public, max-age=3600" },
  { label: "No cache", value: "no-cache" },
];

const TYPES = [
  "text/html; charset=utf-8",
  "text/css; charset=utf-8",
  "text/javascript; charset=utf-8",
  "application/json",
  "text/plain; charset=utf-8",
  "image/svg+xml",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/avif",
  "font/woff2",
  "application/pdf",
  "application/wasm",
  "application/octet-stream",
];

type Row = { key: string; value: string };
const EMPTY: Record<HeaderField, string> = {
  contentType: "",
  cacheControl: "",
  contentDisposition: "",
  contentEncoding: "",
  contentLanguage: "",
};

/**
 * Edit headers and custom metadata. One file opens with its current values; several
 * files or folders only change what's filled in. R2 can't edit in place, so each file
 * is copied onto itself inside R2 (Class A), and files already matching are skipped.
 */
export default function MetadataDialog({
  accountId,
  bucket,
  basePrefix,
  selections,
  onStarted,
  onCancel,
}: {
  accountId: string;
  bucket: string;
  /** Folder the selections sit in. */
  basePrefix: string;
  /** Object keys and folder prefixes ending in "/". */
  selections: string[];
  onStarted: (job: Job) => void;
  onCancel: () => void;
}) {
  const single = selections.length === 1 && !selections[0].endsWith("/") ? selections[0] : null;
  const [meta, setMeta] = useState<ObjectMeta | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [values, setValues] = useState(EMPTY);
  /** Several files: headers to remove from all of them. */
  const [remove, setRemove] = useState<Set<HeaderField>>(new Set());
  const [rows, setRows] = useState<Row[]>([]);
  const [removeKeys, setRemoveKeys] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<PlanSummary | null>(null);

  useEffect(() => {
    if (!single) return;
    api
      .headObject(accountId, bucket, single)
      .then((m) => {
        setMeta(m);
        setValues({
          contentType: m.contentType ?? "",
          cacheControl: m.cacheControl ?? "",
          contentDisposition: m.contentDisposition ?? "",
          contentEncoding: m.contentEncoding ?? "",
          contentLanguage: m.contentLanguage ?? "",
        });
        setRows(Object.entries(m.metadata).map(([key, value]) => ({ key, value })));
      })
      .catch((e) => setLoadError(errorMessage(e)));
  }, [accountId, bucket, single]);

  function changed() {
    if (plan) {
      api.discardPlan(plan.id).catch(() => {});
      setPlan(null);
    }
  }

  function cancel() {
    if (busy) return;
    if (plan) api.discardPlan(plan.id).catch(() => {});
    onCancel();
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && cancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function changes(): MetaChanges {
    const c: MetaChanges = {};
    const filled = rows.filter((r) => r.key.trim());
    if (single && meta) {
      const current: Record<HeaderField, string | null> = {
        contentType: meta.contentType,
        cacheControl: meta.cacheControl,
        contentDisposition: meta.contentDisposition,
        contentEncoding: meta.contentEncoding,
        contentLanguage: meta.contentLanguage,
      };
      for (const f of FIELDS) if (values[f.key].trim() !== (current[f.key] ?? "")) c[f.key] = values[f.key].trim();
      const now = Object.fromEntries(filled.map((r) => [r.key.trim().toLowerCase(), r.value.trim()]));
      const before = meta.metadata;
      const same = Object.keys(now).length === Object.keys(before).length && Object.entries(now).every(([k, v]) => before[k] === v);
      if (!same) {
        c.replaceMetadata = true;
        c.setMetadata = now;
      }
      return c;
    }
    for (const f of FIELDS) {
      if (remove.has(f.key)) c[f.key] = "";
      else if (values[f.key].trim()) c[f.key] = values[f.key].trim();
    }
    if (filled.length) c.setMetadata = Object.fromEntries(filled.map((r) => [r.key.trim(), r.value]));
    const drop = removeKeys.split(",").map((k) => k.trim()).filter(Boolean);
    if (drop.length) c.removeMetadata = drop;
    return c;
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      let p = plan;
      if (!p) {
        const names = selections.map((s) => s.slice(basePrefix.length).replace(/\/$/, ""));
        const label =
          names.length === 1 ? `Update metadata of ${names[0]}` : `Update metadata of ${count(names.length, "item")} in ${bucket}/${basePrefix}`;
        p = await api.planMetadata(accountId, bucket, basePrefix, selections, label, changes());
        // Several files: show what it costs and ask once more.
        if (p.files > 1) {
          setPlan(p);
          return;
        }
      }
      onStarted(await api.startPlan(p.id, false));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const loading = single && !meta && !loadError;

  return createPortal(
    <div
      className="animate-fade fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6"
      onMouseDown={(e) => e.target === e.currentTarget && cancel()}
    >
      <form
        onSubmit={submit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="meta-title"
        className="animate-enter flex max-h-full w-full max-w-lg flex-col rounded-2xl bg-surface shadow-[0_8px_24px_rgba(0,0,0,0.12)] ring-1 ring-line"
      >
        <div className="px-6 pt-6">
          <h2 id="meta-title" className="text-base font-medium">
            Edit metadata
          </h2>
          <p className="mt-1 truncate text-sm text-fg-2" title={single ?? undefined}>
            {single
              ? single.slice(basePrefix.length)
              : `${count(selections.length, "item")} in ${bucket}/${basePrefix}. Only the fields you fill in change`}
          </p>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-auto px-6 pt-5 pb-1">
          {loadError && <Notice tone="error">{loadError}</Notice>}
          {loading ? (
            <div className="flex h-40 items-center justify-center">
              <Spinner />
            </div>
          ) : (
            <>
              <div className="space-y-3">
                {FIELDS.map((f) => {
                  const off = remove.has(f.key);
                  return (
                    <div key={f.key}>
                      <div className="flex items-center justify-between">
                        <label htmlFor={`meta-${f.key}`} className="text-xs font-medium text-fg-2">
                          {f.label}
                        </label>
                        {!single && f.key !== "contentType" && (
                          <label className="flex items-center gap-1.5 text-xs text-fg-3">
                            <input
                              type="checkbox"
                              checked={off}
                              onChange={(e) => {
                                const next = new Set(remove);
                                if (e.target.checked) next.add(f.key);
                                else next.delete(f.key);
                                setRemove(next);
                                changed();
                              }}
                            />
                            Remove
                          </label>
                        )}
                      </div>
                      <input
                        id={`meta-${f.key}`}
                        value={off ? "" : values[f.key]}
                        disabled={off}
                        list={f.key === "contentType" ? "meta-types" : undefined}
                        onChange={(e) => {
                          setValues({ ...values, [f.key]: e.target.value });
                          changed();
                        }}
                        placeholder={single ? (f.key === "contentType" ? f.placeholder : "Not set") : off ? "Removed from every file" : "Leave as is"}
                        spellCheck={false}
                        autoComplete="off"
                        className={`${inputClass} mt-1 font-mono disabled:opacity-50`}
                      />
                      {f.key === "cacheControl" && !off && (
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          {CACHE_PRESETS.map((p) => (
                            <button
                              key={p.label}
                              type="button"
                              onClick={() => {
                                setValues({ ...values, cacheControl: p.value });
                                changed();
                              }}
                              className="h-6 rounded-md bg-sunken px-2 text-xs text-fg-2 ring-1 ring-line ring-inset hover:text-fg"
                            >
                              {p.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
                <datalist id="meta-types">
                  {TYPES.map((t) => (
                    <option key={t} value={t} />
                  ))}
                </datalist>
              </div>

              <div className="border-t border-line pt-4">
                <p className="text-xs font-medium text-fg-2">Custom metadata</p>
                <p className="mt-0.5 text-xs text-fg-3">
                  {single ? "Sent as x-amz-meta-* headers with the file" : "Added to every file, replacing a value with the same name"}
                </p>
                <div className="mt-2 space-y-2">
                  {rows.map((r, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <div className="w-40 shrink-0">
                      <input
                        value={r.key}
                        onChange={(e) => {
                          setRows(rows.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)));
                          changed();
                        }}
                        aria-label="Name"
                        placeholder="name"
                        spellCheck={false}
                        className={`${inputClass} font-mono`}
                      />
                      </div>
                      <div className="min-w-0 flex-1">
                      <input
                        value={r.value}
                        onChange={(e) => {
                          setRows(rows.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)));
                          changed();
                        }}
                        aria-label="Value"
                        placeholder="value"
                        spellCheck={false}
                        className={inputClass}
                      />
                      </div>
                      <IconButton
                        type="button"
                        label="Remove"
                        onClick={() => {
                          setRows(rows.filter((_, j) => j !== i));
                          changed();
                        }}
                      >
                        <X size={14} />
                      </IconButton>
                    </div>
                  ))}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    icon={<Plus size={14} />}
                    onClick={() => setRows([...rows, { key: "", value: "" }])}
                  >
                    Add
                  </Button>
                </div>
                {!single && (
                  <label className="mt-3 block">
                    <span className="text-xs font-medium text-fg-2">Remove names</span>
                    <input
                      value={removeKeys}
                      onChange={(e) => {
                        setRemoveKeys(e.target.value);
                        changed();
                      }}
                      placeholder="owner, draft"
                      spellCheck={false}
                      className={`${inputClass} mt-1 font-mono`}
                    />
                  </label>
                )}
              </div>
            </>
          )}
        </div>

        <div className="px-6 pt-4 pb-6">
          {plan && (
            <p className="mb-3 text-sm text-fg-2">
              R2 can't edit metadata in place, so each of the {count(plan.files, "file")} ({formatBytes(plan.bytes)}) is copied
              onto itself inside R2: one Class A operation per file. Files that already match are skipped
            </p>
          )}
          {error && (
            <Notice tone="error" className="mb-3">
              {error}
            </Notice>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={cancel} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={busy} disabled={!!loading || !!loadError}>
              {plan ? `Update ${count(plan.files, "file")}` : "Save"}
            </Button>
          </div>
        </div>
      </form>
    </div>,
    document.body,
  );
}
