import { useState } from "react";
import { Loader2, Pencil, Plus, ShieldCheck, Trash2, Wifi } from "lucide-react";
import PageHeader from "../components/PageHeader";
import AccountForm from "../components/AccountForm";
import TestResultNote from "../components/TestResultNote";
import { AccountAvatar, Button, EmptyState, IconButton, Notice, Spinner } from "../components/ui";
import { api, errorMessage, type Account, type TestResult } from "../lib/api";
import { forgetAccount } from "../lib/browseCache";
import { useAccounts } from "../lib/useAccounts";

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
        actions={
          <Button icon={<Plus size={16} />} onClick={() => setForm({ mode: "add" })}>
            Tambah akun
          </Button>
        }
      />

      <section className="space-y-4 p-8">
        <div className="card flex gap-3 px-5 py-4">
          <ShieldCheck size={16} className="mt-0.5 shrink-0 text-ok-ink" />
          <div className="text-sm">
            <p className="font-medium">Secret Access Key tersimpan di keychain perangkat ini</p>
            <p className="mt-0.5 text-fg-2">
              Keychain di macOS, Credential Manager di Windows, atau Secret Service di Linux. r2rack tidak punya
              server. Aplikasi menghubungi Cloudflare R2 langsung lewat HTTPS.
            </p>
          </div>
        </div>

        {(error || actionError) && <Notice tone="error">{error || actionError}</Notice>}

        {loading ? (
          <Spinner label="Memuat akun" />
        ) : accounts.length === 0 ? (
          <EmptyState title="Belum ada akun">
            Buat API token di Cloudflare → R2 → Manage R2 API Tokens, lalu tambahkan di sini
          </EmptyState>
        ) : (
          <ul className="card divide-y divide-line overflow-hidden">
            {accounts.map((a) => (
              <li key={a.id} className="px-5 py-4">
                <div className="flex items-center gap-3">
                  <AccountAvatar name={a.name} color={a.color} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-base font-medium">{a.name}</p>
                    <p className="mt-0.5 truncate font-mono text-xs text-fg-3">
                      {short(a.accountId)} · key {short(a.accessKeyId)}
                      {a.buckets.length > 0 && ` · ${a.buckets.join(", ")}`}
                    </p>
                  </div>

                  {confirmDelete === a.id ? (
                    <div className="animate-fade flex items-center gap-2">
                      <span className="text-sm text-fg-2">Hapus akun ini?</span>
                      <Button size="sm" variant="danger" onClick={() => remove(a.id)}>
                        Hapus
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(null)}>
                        Batal
                      </Button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1">
                      <IconButton label="Tes koneksi" onClick={() => test(a.id)} disabled={testing === a.id}>
                        {testing === a.id ? <Loader2 size={16} className="animate-spin" /> : <Wifi size={16} />}
                      </IconButton>
                      <IconButton label="Edit" onClick={() => setForm({ mode: "edit", account: a })}>
                        <Pencil size={16} />
                      </IconButton>
                      <IconButton
                        label="Hapus"
                        onClick={() => setConfirmDelete(a.id)}
                        className="hover:bg-danger-soft hover:text-danger-ink"
                      >
                        <Trash2 size={16} />
                      </IconButton>
                    </div>
                  )}
                </div>
                {tests[a.id] && (
                  <div className="mt-3 pl-12">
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
