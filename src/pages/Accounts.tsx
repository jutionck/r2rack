import { useState } from "react";
import { HardDrive, Loader2, Pencil, Plus, ShieldCheck, Trash2, Wifi } from "lucide-react";
import PageHeader from "../components/PageHeader";
import AccountForm from "../components/AccountForm";
import ServerForm from "../components/ServerForm";
import TestResultNote from "../components/TestResultNote";
import { AccountAvatar, Button, EmptyState, IconButton, Notice, Spinner, pageWidth, cx } from "../components/ui";
import { api, errorMessage, type Account, type Server, type TestResult } from "../lib/api";
import { forgetAccount, serverSession } from "../lib/browseCache";
import { useAccounts } from "../lib/useAccounts";
import { useServers } from "../lib/useServers";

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
  const [deleting, setDeleting] = useState(false);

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
    setDeleting(true);
    try {
      await api.deleteAccount(id);
      forgetAccount(id);
      setConfirmDelete(null);
      setTests(({ [id]: _, ...rest }) => rest);
      await reload();
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <PageHeader
        title="Accounts"
        actions={
          <Button icon={<Plus size={16} />} onClick={() => setForm({ mode: "add" })}>
            Add account
          </Button>
        }
      />

      <section className={cx(pageWidth, "space-y-4 p-8")}>
        <div className="card flex gap-3 px-5 py-4">
          <ShieldCheck size={16} className="mt-0.5 shrink-0 text-ok-ink" />
          <div className="text-sm">
            <p className="font-medium">Secret keys and server passwords are stored in this device's keychain</p>
            <p className="mt-0.5 text-fg-2">
              Keychain on macOS, Credential Manager on Windows, or Secret Service on Linux. r2rack has no server.
              The app talks to Cloudflare R2 directly over HTTPS, and to your servers over SSH.
            </p>
          </div>
        </div>

        {(error || actionError) && <Notice tone="error">{error || actionError}</Notice>}

        {loading ? (
          <Spinner label="Loading accounts" />
        ) : accounts.length === 0 ? (
          <EmptyState title="No accounts yet">
            Create an API token in Cloudflare → R2 → Manage R2 API Tokens, then add it here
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
                      <span className="text-sm text-fg-2">Delete this account?</span>
                      <Button size="sm" variant="danger" loading={deleting} onClick={() => remove(a.id)}>
                        Delete
                      </Button>
                      <Button size="sm" variant="ghost" disabled={deleting} onClick={() => setConfirmDelete(null)}>
                        Cancel
                      </Button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1">
                      <IconButton label="Test connection" onClick={() => test(a.id)} disabled={testing === a.id}>
                        {testing === a.id ? <Loader2 size={16} className="animate-spin" /> : <Wifi size={16} />}
                      </IconButton>
                      <IconButton label="Edit" onClick={() => setForm({ mode: "edit", account: a })}>
                        <Pencil size={16} />
                      </IconButton>
                      <IconButton
                        label="Delete"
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

      <ServersSection />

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

type ServerCheck = { ok: boolean; message: string };

function ServersSection() {
  const { servers, loading, error, reload } = useServers();
  const [form, setForm] = useState<{ server?: Server } | null>(null);
  const [checks, setChecks] = useState<Record<string, ServerCheck>>({});
  const [testing, setTesting] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  async function test(s: Server) {
    setTesting(s.id);
    try {
      const r = await api.testServer(
        { ...s, keyPath: s.keyPath, secret: null, clearSecret: false, hostKey: s.hostKey },
        s.id,
      );
      const check =
        r.status === "ok"
          ? { ok: true, message: `Connected. Opens in ${r.home ?? "the home folder"}` }
          : {
              ok: false,
              message:
                r.status === "changedHost"
                  ? "The server's host key changed. Edit the server to check the new key"
                  : "The server isn't trusted yet. Edit the server and test the connection to trust it",
            };
      setChecks((c) => ({ ...c, [s.id]: check }));
    } catch (e) {
      setChecks((c) => ({ ...c, [s.id]: { ok: false, message: errorMessage(e) } }));
    } finally {
      setTesting(null);
    }
  }

  async function remove(id: string) {
    setDeleting(true);
    setActionError(null);
    try {
      await api.deleteServer(id);
      if (serverSession.location?.serverId === id) serverSession.location = null;
      setConfirmDelete(null);
      await reload();
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <section className={cx(pageWidth, "space-y-4 px-8 pb-8")}>
      <div className="flex items-end justify-between gap-4 pt-2">
        <div>
          <h2 className="text-base font-medium">Servers</h2>
          <p className="mt-0.5 text-sm text-fg-2">
            Your own machines over SSH (SFTP). Browse, preview and download their files in the Browser
          </p>
        </div>
        <Button icon={<Plus size={16} />} onClick={() => setForm({})}>
          Add server
        </Button>
      </div>

      {(error || actionError) && <Notice tone="error">{error || actionError}</Notice>}

      {loading ? null : servers.length === 0 ? (
        <EmptyState title="No servers yet">
          Add a VPS or any machine with SSH. Log in with a key file, your SSH agent or a password
        </EmptyState>
      ) : (
        <ul className="card divide-y divide-line overflow-hidden">
          {servers.map((s) => (
            <li key={s.id} className="px-5 py-4">
              <div className="flex items-center gap-3">
                <span
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
                  style={{ backgroundColor: `${s.color}1f`, color: s.color }}
                >
                  <HardDrive size={16} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-base font-medium">{s.name}</p>
                  <p className="mt-0.5 truncate font-mono text-xs text-fg-3">
                    {s.username}@{s.host}
                    {s.port !== 22 && `:${s.port}`} ·{" "}
                    {s.auth === "key" ? "key file" : s.auth === "agent" ? "SSH agent" : "password"}
                    {s.startDir && ` · ${s.startDir}`}
                  </p>
                </div>
                {confirmDelete === s.id ? (
                  <div className="animate-fade flex items-center gap-2">
                    <span className="text-sm text-fg-2">Remove this server?</span>
                    <Button size="sm" variant="danger" loading={deleting} onClick={() => remove(s.id)}>
                      Remove
                    </Button>
                    <Button size="sm" variant="ghost" disabled={deleting} onClick={() => setConfirmDelete(null)}>
                      Cancel
                    </Button>
                  </div>
                ) : (
                  <div className="flex items-center gap-1">
                    <IconButton label="Test connection" onClick={() => test(s)} disabled={testing === s.id}>
                      {testing === s.id ? <Loader2 size={16} className="animate-spin" /> : <Wifi size={16} />}
                    </IconButton>
                    <IconButton label="Edit" onClick={() => setForm({ server: s })}>
                      <Pencil size={16} />
                    </IconButton>
                    <IconButton
                      label="Remove"
                      onClick={() => setConfirmDelete(s.id)}
                      className="hover:bg-danger-soft hover:text-danger-ink"
                    >
                      <Trash2 size={16} />
                    </IconButton>
                  </div>
                )}
              </div>
              {checks[s.id] && (
                <div className="mt-3 pl-12">
                  <Notice tone={checks[s.id].ok ? "ok" : "error"}>{checks[s.id].message}</Notice>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {form && (
        <ServerForm
          server={form.server}
          onClose={() => setForm(null)}
          onSaved={(s) => {
            setForm(null);
            setChecks(({ [s.id]: _, ...rest }) => rest);
            reload();
          }}
        />
      )}
    </section>
  );
}
