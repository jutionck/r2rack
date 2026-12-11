import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { ChevronRight, Plus } from "lucide-react";
import PageHeader from "../components/PageHeader";
import AccountForm from "../components/AccountForm";
import UsagePanel from "../components/UsagePanel";
import Welcome from "../components/Welcome";
import { AccountAvatar, AccountDot, Button, Notice, ProgressBar, Spinner, cx, pageWidth } from "../components/ui";
import { bucketCache, session } from "../lib/browseCache";
import { count, formatBytes } from "../lib/format";
import { isFinished, useTransfers } from "../lib/transfers";
import { useAccounts } from "../lib/useAccounts";
import type { Account } from "../lib/api";

const n = (v: number) => v.toLocaleString("en-US");

export default function Dashboard() {
  const { accounts, loading, error, reload } = useAccounts();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Account | null>(null);
  const jobs = useTransfers();
  const navigate = useNavigate();
  const colors = Object.fromEntries(accounts.map((a) => [a.id, a.color]));

  const active = jobs.filter((j) => !isFinished(j) && j.status !== "paused").length;
  const downloaded = jobs.reduce((sum, j) => sum + (j.status === "canceled" ? 0 : j.bytesDone), 0);
  const knownBuckets = accounts.reduce((sum, a) => sum + (bucketCache.get(a.id)?.buckets.length ?? 0), 0);

  function openInBrowser(id: string) {
    session.expanded = new Set(session.expanded).add(id);
    navigate("/browser");
  }

  return (
    <>
      <PageHeader
        title="Dashboard"
        actions={
          accounts.length > 0 && (
            <Button icon={<Plus size={16} />} onClick={() => setAdding(true)}>
              Add account
            </Button>
          )
        }
      />
      <section className={cx(pageWidth, "space-y-8 p-8")}>
        {error && <Notice tone="error">{error}</Notice>}
        {loading ? (
          <Spinner label="Loading accounts" />
        ) : accounts.length === 0 ? (
          <Welcome onAddAccount={() => setAdding(true)} />
        ) : (
          <>
            {/* Figures */}
            <div className="grid grid-cols-3 gap-4">
              <Stat label="Connected accounts" value={n(accounts.length)} note={knownBuckets ? `${count(knownBuckets, "bucket")} loaded` : "Open an account to see its buckets"} />
              <Stat
                label="Active transfers"
                value={n(active)}
                note={active ? "Running in the background" : "Nothing running"}
                accent={active > 0}
              />
              <Stat label="Transferred this session" value={formatBytes(downloaded)} note={`${count(jobs.length, "transfer")} since the app opened`} />
            </div>

            {/* Accounts */}
            <div>
              <SectionTitle title="Accounts" />
              <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-4">
                {accounts.map((a) => {
                  const cached = bucketCache.get(a.id);
                  const bucketInfo = cached
                    ? count(cached.buckets.length, "bucket")
                    : a.buckets.length
                      ? `${count(a.buckets.length, "bucket")}, set manually`
                      : "All buckets from token";
                  return (
                    <button
                      key={a.id}
                      onClick={() => openInBrowser(a.id)}
                      className="card group flex flex-col p-5 text-left transition-shadow duration-150 ease-out hover:shadow-[0_0_0_1px_var(--color-line-strong)]"
                    >
                      <div className="flex items-center gap-3">
                        <AccountAvatar name={a.name} color={a.color} />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-base font-medium">{a.name}</p>
                          <p className="mt-0.5 truncate font-mono text-xs text-fg-3">{a.accountId}</p>
                        </div>
                      </div>
                      <div className="mt-5 flex items-center justify-between gap-3 border-t border-line pt-3 text-xs text-fg-2">
                        <span className="min-w-0 truncate tabular-nums">{bucketInfo}</span>
                        <span className="flex shrink-0 items-center gap-0.5 text-fg-3 transition-colors duration-150 group-hover:text-brand-ink">
                          Open in Browser
                          <ChevronRight size={14} />
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <UsagePanel accounts={accounts} onEdit={setEditing} />

            {/* Recent transfers */}
            {jobs.length > 0 && (
              <div>
                <SectionTitle
                  title="Recent transfers"
                  action={
                    <Link to="/transfers" className="text-xs font-medium text-brand-ink hover:underline">
                      View all
                    </Link>
                  }
                />
                <ul className="card divide-y divide-line overflow-hidden">
                  {jobs.slice(0, 4).map((j) => {
                    const ratio = j.bytesTotal ? j.bytesDone / j.bytesTotal : isFinished(j) ? 1 : 0;
                    const tone =
                      j.status === "error" ? "danger" : j.status === "done" ? "ok" : j.status === "canceled" || j.status === "paused" ? "idle" : "brand";
                    return (
                      <li key={j.id} className="grid grid-cols-[minmax(0,1fr)_200px_96px] items-center gap-6 px-5 py-3">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">{j.label}</p>
                          <p className="mt-0.5 flex items-center gap-1.5 text-xs text-fg-3">
                            {colors[j.accountId] && <AccountDot color={colors[j.accountId]} />}
                            <span className="truncate">
                              {j.accountName} · {j.bucket}
                            </span>
                          </p>
                        </div>
                        <ProgressBar value={ratio} tone={tone} indeterminate={j.status === "listing"} />
                        <span
                          className={cx(
                            "text-right text-xs tabular-nums",
                            j.status === "error" ? "text-danger-ink" : "text-fg-2",
                          )}
                        >
                          {j.status === "error"
                            ? "Failed"
                            : j.status === "canceled"
                              ? "Canceled"
                              : j.status === "queued"
                                ? "Queued"
                                : j.status === "paused"
                                  ? "Paused"
                                  : j.status === "verifying"
                                    ? "Checking"
                                : `${Math.round(ratio * 100)}%`}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </>
        )}
      </section>

      {adding && (
        <AccountForm
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            reload();
          }}
        />
      )}
      {editing && (
        <AccountForm
          account={editing}
          focusAnalytics
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      )}
    </>
  );
}

function Stat({ label, value, note, accent }: { label: string; value: string; note: string; accent?: boolean }) {
  return (
    <div className="card px-5 py-4">
      <p className="text-xs text-fg-2">{label}</p>
      <p className={cx("mt-2 text-figure font-medium tabular-nums", accent ? "text-brand-ink" : "text-fg")}>
        {value}
      </p>
      <p className="mt-2 truncate text-xs text-fg-3">{note}</p>
    </div>
  );
}

function SectionTitle({ title, action }: { title: string; action?: React.ReactNode }) {
  return (
    <div className="mb-3 flex items-center justify-between">
      <h2 className="text-base font-medium">{title}</h2>
      {action}
    </div>
  );
}
