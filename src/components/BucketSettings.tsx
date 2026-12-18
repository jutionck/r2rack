import { createPortal } from "react-dom";
// A bucket's CORS rules and lifecycle rules. Each tab saves on its own.
import { useEffect, useState } from "react";
import { Lock, Plus, Trash2, X } from "lucide-react";
import { AccountDot, Button, DialogActions, IconButton, Notice, Spinner, cx, inputClass } from "./ui";
import { api, errorMessage, type Account, type CorsRule, type LifecycleRule } from "../lib/api";

const METHODS = ["GET", "PUT", "POST", "DELETE", "HEAD"];

/** Form state: lists are edited as comma-separated text. */
interface CorsForm {
  origins: string;
  methods: string[];
  headers: string;
  expose: string;
  maxAge: string;
}

const split = (s: string) =>
  s
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

const toForm = (r: CorsRule): CorsForm => ({
  origins: r.allowedOrigins.join(", "),
  methods: r.allowedMethods,
  headers: r.allowedHeaders.join(", "),
  expose: r.exposeHeaders.join(", "),
  maxAge: r.maxAgeSeconds === null ? "" : String(r.maxAgeSeconds),
});

const fromForm = (f: CorsForm): CorsRule => ({
  allowedOrigins: split(f.origins),
  allowedMethods: f.methods,
  allowedHeaders: split(f.headers),
  exposeHeaders: split(f.expose),
  maxAgeSeconds: f.maxAge.trim() === "" ? null : Number(f.maxAge),
});

const UPLOAD_PRESET: CorsForm = {
  origins: "https://example.com",
  methods: ["GET", "PUT", "POST", "HEAD"],
  headers: "*",
  expose: "ETag",
  maxAge: "3600",
};

const numOrNull = (s: string) => (s.trim() === "" ? null : Math.floor(Number(s)));

export default function BucketSettings({
  account,
  bucket,
  onClose,
}: {
  account: Account;
  bucket: string;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"cors" | "lifecycle">("cors");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [cors, setCors] = useState<CorsForm[] | null>(null);
  const [rules, setRules] = useState<LifecycleRule[] | null>(null);
  const [saved, setSaved] = useState<{ cors: string; rules: string }>({ cors: "", rules: "" });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    api
      .getBucketSettings(account.id, bucket)
      .then((s) => {
        const c = s.cors.map(toForm);
        setCors(c);
        setRules(s.lifecycle);
        setSaved({ cors: JSON.stringify(c), rules: JSON.stringify(s.lifecycle) });
      })
      .catch((e) => setLoadError(errorMessage(e)));
  }, [account.id, bucket]);

  const dirty =
    tab === "cors" ? cors !== null && JSON.stringify(cors) !== saved.cors : rules !== null && JSON.stringify(rules) !== saved.rules;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  async function save() {
    setBusy(true);
    setMsg(null);
    try {
      if (tab === "cors" && cors) {
        await api.saveBucketCors(account.id, bucket, cors.map(fromForm));
        setSaved((s) => ({ ...s, cors: JSON.stringify(cors) }));
      } else if (rules) {
        await api.saveBucketLifecycle(account.id, bucket, rules);
        setSaved((s) => ({ ...s, rules: JSON.stringify(rules) }));
      }
      setMsg({ ok: true, text: "Saved" });
    } catch (e) {
      setMsg({ ok: false, text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  }

  const setCorsAt = (i: number, patch: Partial<CorsForm>) =>
    setCors((c) => c && c.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const setRuleAt = (i: number, patch: Partial<LifecycleRule>) =>
    setRules((rs) => rs && rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return createPortal(
    <div
      className="animate-fade fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6"
      onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        className="animate-enter flex h-[min(640px,100%)] w-full max-w-2xl flex-col rounded-2xl bg-surface shadow-[0_8px_24px_rgba(0,0,0,0.12)] ring-1 ring-line"
      >
        <div className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-6">
          <h2 id="settings-title" className="min-w-0 truncate text-base font-medium">
            <span className="font-mono">{bucket}</span> settings
          </h2>
          <span className="flex shrink-0 items-center gap-1.5 text-xs text-fg-3">
            <AccountDot color={account.color} />
            {account.name}
          </span>
          <div role="tablist" className="ml-auto flex rounded-lg bg-sunken p-0.5">
            {(
              [
                ["cors", "CORS"],
                ["lifecycle", "Lifecycle"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                role="tab"
                aria-selected={tab === id}
                onClick={() => {
                  setTab(id);
                  setMsg(null);
                }}
                className={cx(
                  "h-6 rounded-md px-3 text-xs font-medium transition-colors duration-150 ease-out",
                  tab === id ? "bg-surface text-fg shadow-[0_1px_2px_rgba(0,0,0,0.06)]" : "text-fg-2 hover:text-fg",
                )}
              >
                {label}
              </button>
            ))}
          </div>
          <IconButton label="Close" onClick={onClose} disabled={busy}>
            <X size={16} />
          </IconButton>
        </div>

        <div className="min-h-0 flex-1 overflow-auto px-6 py-5">
          {loadError ? (
            <Notice tone="error">{loadError}</Notice>
          ) : !cors || !rules ? (
            <Spinner label="Loading settings" />
          ) : tab === "cors" ? (
            <div className="space-y-4">
              <p className="text-sm text-fg-2">
                Which websites may read files from this bucket or upload into it straight from a browser. r2rack itself
                doesn't need CORS
              </p>
              {cors.length === 0 && <p className="text-sm text-fg-3">No CORS rules. Websites can't use this bucket directly</p>}
              {cors.map((r, i) => (
                <div key={i} className="card space-y-3 p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-fg-2">Rule {i + 1}</span>
                    <IconButton size="sm" label={`Remove rule ${i + 1}`} onClick={() => setCors(cors.filter((_, j) => j !== i))}>
                      <Trash2 size={14} />
                    </IconButton>
                  </div>
                  <TextField
                    label="Allowed origins"
                    hint="Comma separated, or * for any website"
                    value={r.origins}
                    onChange={(v) => setCorsAt(i, { origins: v })}
                  />
                  <div>
                    <span className="text-xs font-medium text-fg-2">Allowed methods</span>
                    <div className="mt-1 flex flex-wrap gap-3">
                      {METHODS.map((m) => (
                        <label key={m} className="flex items-center gap-1.5 font-mono text-xs">
                          <input
                            type="checkbox"
                            checked={r.methods.includes(m)}
                            onChange={(e) =>
                              setCorsAt(i, {
                                methods: e.target.checked
                                  ? METHODS.filter((x) => x === m || r.methods.includes(x))
                                  : r.methods.filter((x) => x !== m),
                              })
                            }
                          />
                          {m}
                        </label>
                      ))}
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    <TextField label="Allowed headers" value={r.headers} onChange={(v) => setCorsAt(i, { headers: v })} />
                    <TextField label="Exposed headers" value={r.expose} onChange={(v) => setCorsAt(i, { expose: v })} />
                    <TextField
                      label="Max age (seconds)"
                      value={r.maxAge}
                      inputMode="numeric"
                      onChange={(v) => setCorsAt(i, { maxAge: v.replace(/\D/g, "") })}
                    />
                  </div>
                </div>
              ))}
              <div className="flex gap-2">
                <Button
                  icon={<Plus size={14} />}
                  onClick={() => setCors([...cors, { origins: "", methods: ["GET"], headers: "", expose: "", maxAge: "" }])}
                >
                  Add rule
                </Button>
                <Button variant="ghost" onClick={() => setCors([...cors, { ...UPLOAD_PRESET }])}>
                  Add rule for browser uploads
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <p className="text-sm text-fg-2">
                Rules R2 applies by itself, about once a day: delete files older than a number of days, and clean up
                uploads that never finished
              </p>
              {rules.length === 0 && <p className="text-sm text-fg-3">No lifecycle rules</p>}
              {rules.map((r, i) => (
                <div key={i} className="card space-y-3 p-4">
                  <div className="flex items-center gap-3">
                    {r.locked ? (
                      <span className="min-w-0 flex-1 truncate font-mono text-sm">{r.id}</span>
                    ) : (
                      <input
                        value={r.id}
                        onChange={(e) => setRuleAt(i, { id: e.target.value })}
                        aria-label="Rule name"
                        spellCheck={false}
                        className={cx(inputClass, "min-w-0 flex-1 font-mono")}
                      />
                    )}
                    <label className="flex shrink-0 items-center gap-1.5 text-sm">
                      <input
                        type="checkbox"
                        checked={r.enabled}
                        disabled={r.locked}
                        onChange={(e) => setRuleAt(i, { enabled: e.target.checked })}
                      />
                      On
                    </label>
                    <IconButton size="sm" label={`Remove ${r.id}`} onClick={() => setRules(rules.filter((_, j) => j !== i))}>
                      <Trash2 size={14} />
                    </IconButton>
                  </div>
                  {r.locked ? (
                    <p className="flex items-start gap-2 text-xs text-fg-3">
                      <Lock size={14} className="mt-px shrink-0" />
                      This rule has settings r2rack can't edit (a date, a storage class change or a filter). It's kept
                      exactly as it is; you can only remove it
                    </p>
                  ) : (
                    <>
                      <TextField
                        label="Folder"
                        hint="Leave empty for the whole bucket"
                        placeholder="Whole bucket"
                        value={r.prefix}
                        onChange={(v) => setRuleAt(i, { prefix: v })}
                      />
                      <DaysRow
                        label="Delete files after"
                        value={r.expireDays}
                        onChange={(d) => setRuleAt(i, { expireDays: d })}
                      />
                      <DaysRow
                        label="Cancel unfinished uploads after"
                        value={r.abortUploadDays}
                        onChange={(d) => setRuleAt(i, { abortUploadDays: d })}
                      />
                    </>
                  )}
                </div>
              ))}
              <Button
                icon={<Plus size={14} />}
                onClick={() =>
                  setRules([
                    ...rules,
                    {
                      id: `rule-${rules.length + 1}`,
                      prefix: "",
                      enabled: true,
                      expireDays: 30,
                      abortUploadDays: null,
                      locked: false,
                    },
                  ])
                }
              >
                Add rule
              </Button>
            </div>
          )}
        </div>

        <div className="flex h-16 shrink-0 items-center gap-3 border-t border-line px-6">
          {msg && (
            <span className={cx("min-w-0 flex-1 truncate text-xs", msg.ok ? "text-ok-ink" : "text-danger-ink")} title={msg.text}>
              {msg.text}
            </span>
          )}
          <DialogActions className="ml-auto">
            <Button variant="ghost" onClick={onClose} disabled={busy}>
              {dirty ? "Discard" : "Close"}
            </Button>
            <Button variant="primary" onClick={save} loading={busy} disabled={!dirty}>
              Save {tab === "cors" ? "CORS" : "lifecycle"}
            </Button>
          </DialogActions>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function TextField({
  label,
  hint,
  value,
  placeholder,
  inputMode,
  onChange,
}: {
  label: string;
  hint?: string;
  value: string;
  placeholder?: string;
  inputMode?: "numeric";
  onChange: (v: string) => void;
}) {
  return (
    <label className="block">
      <span className="text-xs font-medium text-fg-2">{label}</span>
      <input
        value={value}
        placeholder={placeholder}
        inputMode={inputMode}
        onChange={(e) => onChange(e.target.value)}
        spellCheck={false}
        autoComplete="off"
        className={cx(inputClass, "mt-1 font-mono")}
      />
      {hint && <span className="mt-1 block text-xs text-fg-3">{hint}</span>}
    </label>
  );
}

/** "[x] Delete files after [30] days": unchecked means the rule doesn't do this. */
function DaysRow({ label, value, onChange }: { label: string; value: number | null; onChange: (d: number | null) => void }) {
  const on = value !== null;
  return (
    <div className="flex items-center gap-2 text-sm">
      <label className="flex w-60 shrink-0 items-center gap-2 whitespace-nowrap">
        <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked ? 7 : null)} />
        {label}
      </label>
      <input
        value={on && value ? String(value) : ""}
        disabled={!on}
        inputMode="numeric"
        aria-label={`${label}, days`}
        onChange={(e) => onChange(numOrNull(e.target.value.replace(/\D/g, "")) ?? 0)}
        className={cx(inputClass.replace("w-full", ""), "w-20 text-right tabular-nums disabled:opacity-50")}
      />
      <span className={cx(!on && "text-fg-3")}>days</span>
    </div>
  );
}
