import { useCallback, useEffect, useState } from "react";
import { RotateCw } from "lucide-react";
import { AccountDot, Button, IconButton, Notice, ProgressBar, Spinner, cx } from "./ui";
import { api, errorMessage, type Account, type Usage } from "../lib/api";
import { count, formatBytes } from "../lib/format";

/** R2 free tier, per Cloudflare account and month: https://developers.cloudflare.com/r2/pricing/ */
const FREE = { bytes: 10 * 1024 ** 3, classA: 1_000_000, classB: 10_000_000 };
const WARN_AT = 0.8;

const n = (v: number) => v.toLocaleString("en-US");
const timeFmt = new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const dayFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

// Last result per account for this session, so switching pages doesn't refetch.
const memory = new Map<string, Usage>();

/** Storage and operations per account. Each account is compared with its own free tier; nothing is summed. */
export default function UsagePanel({ accounts, onEdit }: { accounts: Account[]; onEdit: (a: Account) => void }) {
  const tracked = accounts.filter((a) => a.hasAnalytics);
  const untracked = accounts.filter((a) => !a.hasAnalytics);

  return (
    <div>
      <div className="mb-3">
        <h2 className="text-base font-medium">Usage</h2>
        <p className="mt-0.5 text-xs text-fg-3">
          Each account against its own free tier: 10 GB-month of storage, 1 million Class A and 10 million Class B
          operations a month
        </p>
      </div>
      {tracked.length > 0 && (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(320px,1fr))] gap-4">
          {tracked.map((a) => (
            <UsageCard key={`${a.id}:${a.updatedAt}`} account={a} />
          ))}
        </div>
      )}
      {untracked.length > 0 && (
        <div className={cx("card divide-y divide-line", tracked.length > 0 && "mt-4")}>
          {untracked.map((a) => (
            <div key={a.id} className="flex items-center gap-3 px-5 py-3">
              <AccountDot color={a.color} />
              <p className="min-w-0 flex-1 truncate text-sm">
                <span className="font-medium">{a.name}</span>
                <span className="text-fg-3"> · Add an analytics token to see storage and operations</span>
              </p>
              <Button size="sm" onClick={() => onEdit(a)}>
                Add token
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function UsageCard({ account }: { account: Account }) {
  const [usage, setUsage] = useState<Usage | null>(() => memory.get(account.id) ?? null);
  const [loading, setLoading] = useState(!memory.has(account.id));
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (refresh: boolean) => {
      setLoading(true);
      setError(null);
      try {
        const u = await api.getUsage(account.id, refresh);
        memory.set(account.id, u);
        setUsage(u);
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        setLoading(false);
      }
    },
    [account.id],
  );

  useEffect(() => {
    // Rust caches for 10 minutes, so this is cheap when the data is fresh.
    load(false);
  }, [load]);

  return (
    <div className="card flex flex-col p-5">
      <div className="flex items-center gap-2">
        <AccountDot color={account.color} />
        <p className="min-w-0 flex-1 truncate text-sm font-medium">{account.name}</p>
        {usage && <span className="text-xs text-fg-3 tabular-nums">Updated {timeFmt.format(usage.fetchedAt)}</span>}
        <IconButton label="Refresh usage" onClick={() => load(true)} disabled={loading}>
          <RotateCw size={14} className={cx(loading && usage && "animate-spin")} />
        </IconButton>
      </div>

      {error && (
        <Notice tone="error" className="mt-4">
          {error}
        </Notice>
      )}
      {!usage && loading && (
        <div className="py-6">
          <Spinner label="Loading usage" />
        </div>
      )}

      {usage && (
        <>
          <div className="mt-4 space-y-4">
            <Meter
              label="Storage"
              value={formatBytes(usage.bytes)}
              ratio={usage.bytes / FREE.bytes}
              note={
                usage.storageAt
                  ? count(usage.objects, "object")
                  : "No storage data from Cloudflare yet"
              }
            />
            <Meter
              label="Class A operations"
              value={n(usage.classA)}
              ratio={usage.classA / FREE.classA}
              note={`Since ${dayFmt.format(new Date(usage.monthStart))}. Lists, uploads, copies`}
            />
            <Meter
              label="Class B operations"
              value={n(usage.classB)}
              ratio={usage.classB / FREE.classB}
              note={`Since ${dayFmt.format(new Date(usage.monthStart))}. Downloads, previews, file details`}
            />
          </div>

          {usage.buckets.length > 0 && (
            <div className="mt-5 border-t border-line pt-3">
              <ul className="space-y-1">
                {usage.buckets.slice(0, 4).map((b) => (
                  <li key={b.name} className="flex items-center justify-between gap-3 text-xs">
                    <span className="min-w-0 truncate font-mono text-fg-2">{b.name}</span>
                    <span className="shrink-0 text-fg-3 tabular-nums">{formatBytes(b.bytes)}</span>
                  </li>
                ))}
              </ul>
              {usage.buckets.length > 4 && (
                <p className="mt-1 text-xs text-fg-3">and {count(usage.buckets.length - 4, "more bucket")}</p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Meter({ label, value, ratio, note }: { label: string; value: string; ratio: number; note: string }) {
  const pct = Math.round(ratio * 100);
  const high = ratio >= WARN_AT;
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-xs text-fg-2">{label}</span>
        <span className="text-sm font-medium tabular-nums">
          {value}
          <span className={cx("ml-1.5 text-xs font-normal", high ? "text-danger-ink" : "text-fg-3")}>
            {ratio > 0 && pct === 0 ? "<1%" : `${n(pct)}%`}
          </span>
        </span>
      </div>
      <ProgressBar value={ratio} tone={high ? "danger" : "brand"} className="mt-1.5" />
      <p className="mt-1 truncate text-xs text-fg-3">
        {ratio >= 1 ? "Over the free tier" : note}
      </p>
    </div>
  );
}
