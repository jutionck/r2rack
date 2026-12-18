import { createPortal } from "react-dom";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ArrowUpRight, Check, X } from "lucide-react";
import { api, errorMessage, type Account, type AccountInput, type TestResult } from "../lib/api";
import TestResultNote from "./TestResultNote";
import { Button, DialogActions, Field, IconButton, Notice, inputClass } from "./ui";

export const ANALYTICS_TOKEN_DOCS =
  "https://developers.cloudflare.com/analytics/graphql-api/getting-started/authentication/api-token-auth/";

export const ACCOUNT_COLORS = [
  "#f6821f",
  "#2563eb",
  "#16a34a",
  "#9333ea",
  "#db2777",
  "#0891b2",
  "#ca8a04",
  "#525252",
];

export default function AccountForm({
  account,
  focusAnalytics,
  onClose,
  onSaved,
}: {
  account?: Account;
  /** Opened from the Dashboard's "Add token": start in the analytics field. */
  focusAnalytics?: boolean;
  onClose: () => void;
  onSaved: (a: Account) => void;
}) {
  const editing = !!account;
  const [name, setName] = useState(account?.name ?? "");
  const [accountId, setAccountId] = useState(account?.accountId ?? "");
  const [accessKeyId, setAccessKeyId] = useState(account?.accessKeyId ?? "");
  const [secret, setSecret] = useState("");
  const [color, setColor] = useState(account?.color ?? ACCOUNT_COLORS[0]);
  const [buckets, setBuckets] = useState(account?.buckets.join(", ") ?? "");
  const [analyticsToken, setAnalyticsToken] = useState("");
  const [clearAnalytics, setClearAnalytics] = useState(false);
  const hasAnalytics = !!account?.hasAnalytics && !clearAnalytics;

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<TestResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The form scrolls on small windows: bring a test result or error into view when it arrives.
  const resultRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (test || error) resultRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [test, error]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const input = (): AccountInput => ({
    name,
    accountId,
    accessKeyId,
    secretAccessKey: secret || undefined,
    color,
    buckets: buckets.split(/[\s,]+/).filter(Boolean),
    analyticsToken: analyticsToken || undefined,
    clearAnalytics,
  });

  async function runTest() {
    setTesting(true);
    setError(null);
    setTest(null);
    try {
      setTest(await api.testConnection(input(), account?.id));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setTesting(false);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const saved = editing
        ? await api.updateAccount(account.id, input())
        : await api.createAccount(input());
      onSaved(saved);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  return createPortal(
    <div
      className="animate-fade fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <form
        onSubmit={submit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="account-form-title"
        className="animate-enter flex max-h-full w-full max-w-lg flex-col rounded-2xl bg-surface shadow-[0_8px_24px_rgba(0,0,0,0.12)] ring-1 ring-line"
      >
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-line pr-3 pl-6">
          <h2 id="account-form-title" className="text-base font-medium">
            {editing ? "Edit account" : "Add R2 account"}
          </h2>
          <IconButton label="Close" type="button" onClick={onClose}>
            <X size={16} />
          </IconButton>
        </div>

        <div className="space-y-4 overflow-auto px-6 py-5">
          <div className="grid grid-cols-[1fr_auto] items-end gap-4">
            <Field label="Name">
              <input
                className={inputClass}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Personal, Client A"
                autoFocus={!focusAnalytics}
                required
              />
            </Field>
            <div>
              <span className="text-xs font-medium text-fg-2">Color</span>
              <div className="mt-1 flex h-8 items-center gap-1.5">
                {ACCOUNT_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setColor(c)}
                    aria-label={`Color ${c}`}
                    aria-pressed={color === c}
                    className="flex h-5 w-5 items-center justify-center rounded-full ring-1 ring-black/10 ring-inset transition-transform duration-150 ease-out active:scale-90"
                    style={{ backgroundColor: c }}
                  >
                    {color === c && <Check size={12} className="text-white" style={{ strokeWidth: 2.5 }} />}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <Field label="Account ID" hint="32 hex characters, shown in the Cloudflare dashboard under R2 (top right)">
            <input
              className={`${inputClass} font-mono`}
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              spellCheck={false}
              required
            />
          </Field>

          <Field label="Access Key ID">
            <input
              className={`${inputClass} font-mono`}
              value={accessKeyId}
              onChange={(e) => setAccessKeyId(e.target.value)}
              spellCheck={false}
              autoComplete="off"
              required
            />
          </Field>

          <Field
            label="Secret Access Key"
            hint={
              editing
                ? "Leave empty to keep the stored secret"
                : "Stored in the operating system keychain"
            }
          >
            <input
              type="password"
              className={`${inputClass} font-mono`}
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder={editing ? "Stored in keychain" : ""}
              spellCheck={false}
              autoComplete="off"
              required={!editing}
            />
          </Field>

          <Field
            label="Buckets (optional)"
            hint="Only for tokens limited to specific buckets. Separate with commas"
          >
            <input
              className={`${inputClass} font-mono`}
              value={buckets}
              onChange={(e) => setBuckets(e.target.value)}
              placeholder="media, backup"
              spellCheck={false}
            />
          </Field>

          <div className="border-t border-line pt-4">
            <Field
              label="Analytics token (optional)"
              hint={
                <>
                  A Cloudflare API token with Account Analytics Read, used to show storage and operations on the
                  Dashboard. Stored in the keychain.{" "}
                  <button
                    type="button"
                    onClick={() => openUrl(ANALYTICS_TOKEN_DOCS)}
                    className="inline-flex items-center gap-0.5 font-medium text-brand-ink hover:underline"
                  >
                    How to create one
                    <ArrowUpRight size={12} />
                  </button>
                </>
              }
            >
              <div className="flex gap-2">
                <input
                  type="password"
                  className={`${inputClass} font-mono`}
                  value={analyticsToken}
                  onChange={(e) => {
                    setAnalyticsToken(e.target.value);
                    if (e.target.value) setClearAnalytics(false);
                  }}
                  placeholder={hasAnalytics ? "Stored in keychain" : ""}
                  autoFocus={focusAnalytics}
                  spellCheck={false}
                  autoComplete="off"
                />
                {hasAnalytics && !analyticsToken && (
                  <Button type="button" variant="ghost" onClick={() => setClearAnalytics(true)}>
                    Remove
                  </Button>
                )}
              </div>
            </Field>
            {clearAnalytics && (
              <p className="mt-1 text-xs text-fg-3">
                The token will be removed when you save.{" "}
                <button
                  type="button"
                  onClick={() => setClearAnalytics(false)}
                  className="font-medium text-brand-ink hover:underline"
                >
                  Keep it
                </button>
              </p>
            )}
          </div>

          <div ref={resultRef} className="flex flex-col gap-3 empty:hidden">
            {test && <TestResultNote result={test} />}
            {error && <Notice tone="error">{error}</Notice>}
          </div>
        </div>

        <div className="flex h-16 shrink-0 items-center justify-between gap-2 border-t border-line px-6">
          <Button type="button" onClick={runTest} loading={testing} disabled={saving}>
            Test connection
          </Button>
          <DialogActions>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={saving}>
              Save
            </Button>
          </DialogActions>
        </div>
      </form>
    </div>,
    document.body,
  );
}
