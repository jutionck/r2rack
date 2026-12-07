import { useState, type FormEvent, type ReactNode } from "react";
import { Loader2, X } from "lucide-react";
import { api, errorMessage, type Account, type AccountInput, type TestResult } from "../lib/api";
import TestResultNote from "./TestResultNote";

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

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="text-xs font-medium text-neutral-700">{label}</span>
      <div className="mt-1">{children}</div>
      {hint && <p className="mt-1 text-xs text-neutral-500">{hint}</p>}
    </label>
  );
}

const inputCls =
  "w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm outline-none select-text focus:border-neutral-500 focus:ring-2 focus:ring-neutral-200";

export default function AccountForm({
  account,
  onClose,
  onSaved,
}: {
  account?: Account;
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

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<TestResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const input = (): AccountInput => ({
    name,
    accountId,
    accessKeyId,
    secretAccessKey: secret || undefined,
    color,
    buckets: buckets.split(/[\s,]+/).filter(Boolean),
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

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-6">
      <form
        onSubmit={submit}
        className="flex max-h-full w-full max-w-lg flex-col rounded-lg bg-white shadow-xl"
      >
        <div className="flex items-center justify-between border-b border-neutral-200 px-5 py-4">
          <h2 className="text-sm font-semibold">{editing ? "Edit akun" : "Tambah akun R2"}</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-neutral-500 hover:bg-neutral-100"
            aria-label="Tutup"
          >
            <X size={16} />
          </button>
        </div>

        <div className="space-y-4 overflow-auto px-5 py-4">
          <Field label="Nama">
            <input
              className={inputCls}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="mis. Pribadi, Klien A"
              autoFocus
              required
            />
          </Field>

          <Field label="Warna">
            <div className="flex gap-2">
              {ACCOUNT_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setColor(c)}
                  className={`h-6 w-6 rounded-full ring-offset-2 ${color === c ? "ring-2 ring-neutral-400" : ""}`}
                  style={{ backgroundColor: c }}
                  aria-label={c}
                />
              ))}
            </div>
          </Field>

          <Field label="Account ID" hint="32 karakter hex, ada di dashboard Cloudflare → R2 (kanan atas).">
            <input
              className={`${inputCls} font-mono`}
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              spellCheck={false}
              required
            />
          </Field>

          <Field label="Access Key ID">
            <input
              className={`${inputCls} font-mono`}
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
                ? "Kosongkan untuk tetap memakai secret yang tersimpan."
                : "Disimpan di keychain sistem operasi, tidak pernah ke file atau database."
            }
          >
            <input
              type="password"
              className={`${inputCls} font-mono`}
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder={editing ? "••••••••  (tersimpan)" : ""}
              spellCheck={false}
              autoComplete="off"
              required={!editing}
            />
          </Field>

          <Field
            label="Bucket (opsional)"
            hint="Untuk token yang hanya punya akses ke bucket tertentu. Pisahkan dengan koma. Token “Admin Read” tidak perlu ini."
          >
            <input
              className={`${inputCls} font-mono`}
              value={buckets}
              onChange={(e) => setBuckets(e.target.value)}
              placeholder="media, backup"
              spellCheck={false}
            />
          </Field>

          {test && <TestResultNote result={test} />}
          {error && (
            <p className="whitespace-pre-line rounded-md bg-red-50 px-3 py-2 text-xs text-red-800">
              {error}
            </p>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-neutral-200 px-5 py-3">
          <button
            type="button"
            onClick={runTest}
            disabled={testing || saving}
            className="flex items-center gap-1.5 rounded-md border border-neutral-300 px-3 py-1.5 text-sm hover:bg-neutral-50 disabled:opacity-50"
          >
            {testing && <Loader2 size={14} className="animate-spin" />}
            Test koneksi
          </button>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md px-3 py-1.5 text-sm text-neutral-600 hover:bg-neutral-100"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={saving}
              className="flex items-center gap-1.5 rounded-md bg-neutral-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50"
            >
              {saving && <Loader2 size={14} className="animate-spin" />}
              Simpan
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
