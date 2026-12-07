import { useState } from "react";
import { Loader2, Pencil, Plus, Trash2, Wifi } from "lucide-react";
import PageHeader from "../components/PageHeader";
import AccountForm from "../components/AccountForm";
import TestResultNote from "../components/TestResultNote";
import { api, errorMessage, type Account, type TestResult } from "../lib/api";
import { useAccounts } from "../lib/useAccounts";
import { forgetAccount } from "../lib/browseCache";

type FormState = { mode: "closed" } | { mode: "add" } | { mode: "edit"; account: Account };

function short(id: string) {
  return id.length > 12 ? `${id.slice(0, 6)}…${id.slice(-4)}` : id;
}

export default function Accounts() {
  const { accounts, loading, error, reload } = useAccounts();
  const [form, setForm] = useState<FormState>({ mode: "closed" });
  const [tests, setTests] = useState<Record<string, TestResult>>({});
  const [testing, setTesting] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  async function test(id: string) {
    setTesting(id);
    setActionError(null);
    try {
      const r = await api.testAccount(id);
      setTests((t) => ({ ...t, [id]: r }));
    } catch (e) {
      setTests((t) => ({ ...t, [id]: { ok: false, mode: null, buckets: [], message: errorMessage(e) } }));
    } finally {
      setTesting(null);
    }
  }

  async function remove(id: string) {
    setActionError(null);
    try {
      await api.deleteAccount(id);
      forgetAccount(id);
      setConfirmDelete(null);
      setTests(({ [id]: _, ...rest }) => rest);
      await reload();
    } catch (e) {
      setActionError(errorMessage(e));
    }
  }

  return (
    <>
      <PageHeader
        title="Akun"
        description="Akun R2 yang terhubung lewat API token. Secret disimpan di keychain sistem."
        actions={
          <button
            onClick={() => setForm({ mode: "add" })}
            className="flex items-center gap-1.5 rounded-md bg-neutral-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-neutral-800"
          >
            <Plus size={15} />
            Tambah akun
          </button>
        }
      />

      <section className="space-y-3 p-8">
        {(error || actionError) && (
          <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{error || actionError}</p>
        )}

        {loading ? (
          <p className="text-sm text-neutral-500">Memuat…</p>
        ) : accounts.length === 0 ? (
          <div className="rounded-lg border border-dashed border-neutral-300 p-10 text-center text-sm text-neutral-500">
            <p>Belum ada akun.</p>
            <p className="mt-1">
              Buat API token di Cloudflare → R2 → <em>Manage R2 API Tokens</em>, lalu tambahkan di sini.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-neutral-200 overflow-hidden rounded-lg border border-neutral-200 bg-white">
            {accounts.map((a) => (
              <li key={a.id} className="px-5 py-4">
                <div className="flex items-center gap-4">
                  <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: a.color }} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{a.name}</p>
                    <p className="mt-0.5 font-mono text-xs text-neutral-500">
                      {short(a.accountId)} · key {short(a.accessKeyId)}
                      {a.buckets.length > 0 && ` · ${a.buckets.join(", ")}`}
                    </p>
                  </div>

                  {confirmDelete === a.id ? (
                    <div className="flex items-center gap-2 text-sm">
                      <span className="text-neutral-600">Hapus akun ini?</span>
                      <button
                        onClick={() => remove(a.id)}
                        className="rounded-md bg-red-600 px-2.5 py-1 text-white hover:bg-red-700"
                      >
                        Hapus
                      </button>
                      <button
                        onClick={() => setConfirmDelete(null)}
                        className="rounded-md px-2.5 py-1 text-neutral-600 hover:bg-neutral-100"
                      >
                        Batal
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1">
                      <IconButton label="Test koneksi" onClick={() => test(a.id)} disabled={testing === a.id}>
                        {testing === a.id ? <Loader2 size={15} className="animate-spin" /> : <Wifi size={15} />}
                      </IconButton>
                      <IconButton label="Edit" onClick={() => setForm({ mode: "edit", account: a })}>
                        <Pencil size={15} />
                      </IconButton>
                      <IconButton label="Hapus" onClick={() => setConfirmDelete(a.id)}>
                        <Trash2 size={15} />
                      </IconButton>
                    </div>
                  )}
                </div>
                {tests[a.id] && (
                  <div className="mt-3 pl-7">
                    <TestResultNote result={tests[a.id]} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {form.mode !== "closed" && (
        <AccountForm
          account={form.mode === "edit" ? form.account : undefined}
          onClose={() => setForm({ mode: "closed" })}
          onSaved={(a) => {
            setForm({ mode: "closed" });
            forgetAccount(a.id);
            setTests(({ [a.id]: _, ...rest }) => rest);
            reload();
          }}
        />
      )}
    </>
  );
}

function IconButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className="rounded-md p-2 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 disabled:opacity-50"
    >
      {children}
    </button>
  );
}
