import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import type { BulkDownload } from "../lib/download";
import { downloadBulk } from "../lib/download";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowUp,
  ChevronRight,
  Database,
  Download,
  File,
  Folder,
  Loader2,
  RefreshCw,
  Search,
} from "lucide-react";
import PageHeader from "../components/PageHeader";
import FileDetail from "../components/FileDetail";
import { api, errorMessage, type Account, type BucketList } from "../lib/api";
import {
  bucketCache,
  listingCache,
  listingKey,
  session,
  type Listing,
  type Location,
} from "../lib/browseCache";
import { formatBytes, formatDate } from "../lib/format";
import { useAccounts } from "../lib/useAccounts";

const ROW_HEIGHT = 36;

type Load<T> = { status: "loading" } | { status: "error"; error: string } | { status: "ok"; data: T };

export default function Browser() {
  const { accounts, loading, error } = useAccounts();
  const [location, setLocation] = useState<Location | null>(session.location);

  const navigate = useCallback((l: Location) => {
    session.location = l;
    setLocation(l);
  }, []);

  // Drop a restored location whose account was deleted.
  const account = accounts.find((a) => a.id === location?.accountId);
  useEffect(() => {
    if (!loading && location && !account) {
      session.location = null;
      setLocation(null);
    }
  }, [loading, location, account]);

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Browser" description="Jelajahi bucket dan folder dari semua akun." />
      {error && <p className="m-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
      {!loading && accounts.length === 0 ? (
        <section className="p-8">
          <div className="rounded-lg border border-dashed border-neutral-300 p-10 text-center text-sm text-neutral-500">
            Belum ada akun.{" "}
            <Link to="/accounts" className="font-medium text-neutral-900 underline underline-offset-2">
              Tambah akun R2
            </Link>{" "}
            dulu.
          </div>
        </section>
      ) : (
        <div className="flex min-h-0 flex-1">
          <AccountTree accounts={accounts} location={location} onSelect={navigate} />
          <div className="flex min-w-0 flex-1 bg-white">
            {location && account ? (
              <ObjectView key={listingKey(location)} account={account} location={location} onNavigate={navigate} />
            ) : (
              <div className="flex flex-1 items-center justify-center text-sm text-neutral-500">
                Pilih bucket di panel kiri.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Left panel: account → bucket tree
// ---------------------------------------------------------------------------

function AccountTree({
  accounts,
  location,
  onSelect,
}: {
  accounts: Account[];
  location: Location | null;
  onSelect: (l: Location) => void;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(session.expanded));
  const [buckets, setBuckets] = useState<Record<string, Load<BucketList>>>(() => {
    const init: Record<string, Load<BucketList>> = {};
    for (const [id, data] of bucketCache) init[id] = { status: "ok", data };
    return init;
  });

  const load = useCallback(async (id: string, force = false) => {
    if (!force && bucketCache.has(id)) return;
    setBuckets((b) => ({ ...b, [id]: { status: "loading" } }));
    try {
      const data = await api.listBuckets(id);
      bucketCache.set(id, data);
      setBuckets((b) => ({ ...b, [id]: { status: "ok", data } }));
    } catch (e) {
      setBuckets((b) => ({ ...b, [id]: { status: "error", error: errorMessage(e) } }));
    }
  }, []);

  // Accounts expanded earlier (or opened from the Dashboard) need their buckets.
  useEffect(() => {
    expanded.forEach((id) => load(id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function toggle(id: string) {
    const next = new Set(expanded);
    if (next.has(id)) next.delete(id);
    else {
      next.add(id);
      load(id);
    }
    session.expanded = next;
    setExpanded(next);
  }

  return (
    <aside className="w-64 shrink-0 overflow-auto border-r border-neutral-200 bg-neutral-50 py-2">
      {accounts.map((a) => {
        const open = expanded.has(a.id);
        const state = buckets[a.id];
        return (
          <div key={a.id}>
            <div className="group flex items-center pr-2">
              <button
                onClick={() => toggle(a.id)}
                className="flex min-w-0 flex-1 items-center gap-1.5 px-2 py-1.5 text-left text-sm hover:bg-neutral-100"
              >
                <ChevronRight
                  size={14}
                  className={`shrink-0 text-neutral-400 transition-transform ${open ? "rotate-90" : ""}`}
                />
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: a.color }} />
                <span className="truncate font-medium">{a.name}</span>
              </button>
              {open && state?.status !== "loading" && (
                <button
                  onClick={() => load(a.id, true)}
                  title="Muat ulang daftar bucket"
                  className="rounded p-1 text-neutral-400 opacity-0 hover:bg-neutral-200 hover:text-neutral-700 group-hover:opacity-100"
                >
                  <RefreshCw size={12} />
                </button>
              )}
            </div>

            {open && (
              <div className="pb-1">
                {state?.status === "loading" && (
                  <p className="flex items-center gap-1.5 py-1 pl-9 text-xs text-neutral-500">
                    <Loader2 size={12} className="animate-spin" /> Memuat bucket…
                  </p>
                )}
                {state?.status === "error" && (
                  <p className="py-1 pr-2 pl-9 text-xs text-red-700">{state.error}</p>
                )}
                {state?.status === "ok" && state.data.buckets.length === 0 && (
                  <p className="py-1 pl-9 text-xs text-neutral-500">Tidak ada bucket.</p>
                )}
                {state?.status === "ok" &&
                  state.data.buckets.map((b) => {
                    const active = location?.accountId === a.id && location.bucket === b.name;
                    return (
                      <button
                        key={b.name}
                        onClick={() => onSelect({ accountId: a.id, bucket: b.name, prefix: "" })}
                        className={`flex w-full items-center gap-2 py-1.5 pr-2 pl-9 text-left text-sm ${
                          active ? "bg-neutral-200/70 font-medium" : "text-neutral-700 hover:bg-neutral-100"
                        }`}
                      >
                        <Database size={13} className="shrink-0 text-neutral-400" />
                        <span className="truncate">{b.name}</span>
                      </button>
                    );
                  })}
                {state?.status === "ok" && state.data.source === "manual" && (
                  <p className="py-1 pr-2 pl-9 text-[11px] text-neutral-400">
                    Token bucket-scoped: menampilkan bucket yang diisi manual.
                  </p>
                )}
              </div>
            )}
          </div>
        );
      })}
    </aside>
  );
}

// ---------------------------------------------------------------------------
// Right panel: folder / object listing
// ---------------------------------------------------------------------------

type Row =
  | { type: "folder"; name: string; prefix: string }
  | { type: "object"; name: string; key: string; size: number; lastModified: number | null };

function ObjectView({
  account,
  location,
  onNavigate,
}: {
  account: Account;
  location: Location;
  onNavigate: (l: Location) => void;
}) {
  const key = listingKey(location);
  const [state, setState] = useState<Load<Listing>>(() => {
    const cached = listingCache.get(key);
    return cached ? { status: "ok", data: cached } : { status: "loading" };
  });
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<{ key: string; name: string } | null>(null);
  /** Checked object keys and folder prefixes, for bulk download. */
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const rowId = (r: Row) => (r.type === "folder" ? r.prefix : r.key);
  function toggleCheck(id: string) {
    setChecked((c) => {
      const n = new Set(c);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }

  const fetchFirst = useCallback(async () => {
    setState({ status: "loading" });
    setMoreError(null);
    try {
      const page = await api.listObjects(location.accountId, location.bucket, location.prefix);
      listingCache.set(key, page);
      setState({ status: "ok", data: page });
    } catch (e) {
      setState({ status: "error", error: errorMessage(e) });
    }
  }, [key, location]);

  useEffect(() => {
    if (!listingCache.has(key)) fetchFirst();
  }, [key, fetchFirst]);

  async function loadMore() {
    if (state.status !== "ok" || !state.data.nextToken) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await api.listObjects(
        location.accountId,
        location.bucket,
        location.prefix,
        state.data.nextToken,
      );
      const merged: Listing = {
        folders: [...state.data.folders, ...page.folders],
        objects: [...state.data.objects, ...page.objects],
        nextToken: page.nextToken,
      };
      listingCache.set(key, merged);
      setState({ status: "ok", data: merged });
    } catch (e) {
      setMoreError(errorMessage(e));
    } finally {
      setLoadingMore(false);
    }
  }

  const rows = useMemo<Row[]>(() => {
    if (state.status !== "ok") return [];
    const q = filter.trim().toLowerCase();
    const match = (n: string) => !q || n.toLowerCase().includes(q);
    return [
      ...state.data.folders
        .filter((f) => match(f.name))
        .map((f): Row => ({ type: "folder", name: f.name, prefix: f.prefix })),
      ...state.data.objects
        .filter((o) => match(o.name))
        .map((o): Row => ({ type: "object", ...o })),
    ];
  }, [state, filter]);

  const segments = location.prefix.split("/").filter(Boolean);
  const goPrefix = (prefix: string) => onNavigate({ ...location, prefix });
  const parentPrefix = segments.length ? segments.slice(0, -1).map((s) => `${s}/`).join("") : null;

  const allChecked = rows.length > 0 && rows.every((r) => checked.has(rowId(r)));
  function toggleAll() {
    setChecked(allChecked ? new Set() : new Set(rows.map(rowId)));
  }

  function bulkParams(): BulkDownload {
    const base = { accountId: location.accountId, bucket: location.bucket };
    if (checked.size > 0) {
      const selections = [...checked];
      const single = selections.length === 1 ? selections[0].slice(location.prefix.length).replace(/\/$/, "") : null;
      const zipName = single ?? `${segments[segments.length - 1] ?? location.bucket}-${selections.length}-item`;
      return {
        ...base,
        basePrefix: location.prefix,
        selections,
        wrap: null,
        label: single ?? `${selections.length} item dari ${location.bucket}/${location.prefix}`,
        zipName,
      };
    }
    if (segments.length === 0) {
      return {
        ...base,
        basePrefix: "",
        selections: [""],
        wrap: location.bucket,
        label: `${location.bucket} (seluruh bucket)`,
        zipName: location.bucket,
      };
    }
    return {
      ...base,
      basePrefix: parentPrefix ?? "",
      selections: [location.prefix],
      wrap: null,
      label: `${location.bucket}/${location.prefix}`,
      zipName: segments[segments.length - 1],
    };
  }

  async function startBulk(mode: "folder" | "zip") {
    setNotice(null);
    try {
      const job = await downloadBulk(mode, bulkParams());
      if (job) {
        setChecked(new Set());
        setNotice({ ok: true, text: `Ditambahkan ke antrian: ${job.label}` });
      }
    } catch (e) {
      setNotice({ ok: false, text: errorMessage(e) });
    }
  }

  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
  });

  return (
    <div className="flex min-w-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Toolbar: breadcrumb + filter + refresh */}
        <div className="flex items-center gap-2 border-b border-neutral-200 px-4 py-2">
          <button
            onClick={() => parentPrefix !== null && goPrefix(parentPrefix)}
            disabled={parentPrefix === null}
            title="Naik satu folder"
            className="rounded p-1.5 text-neutral-500 hover:bg-neutral-100 disabled:opacity-30"
          >
            <ArrowUp size={15} />
          </button>
          <nav className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden text-sm">
            <span className="flex shrink-0 items-center gap-1.5 text-neutral-500">
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: account.color }} />
              {account.name}
            </span>
            <ChevronRight size={13} className="shrink-0 text-neutral-300" />
            <Crumb label={location.bucket} onClick={() => goPrefix("")} current={segments.length === 0} />
            {segments.map((seg, i) => (
              <span key={i} className="flex min-w-0 items-center gap-1">
                <ChevronRight size={13} className="shrink-0 text-neutral-300" />
                <Crumb
                  label={seg}
                  current={i === segments.length - 1}
                  onClick={() => goPrefix(segments.slice(0, i + 1).map((s) => `${s}/`).join(""))}
                />
              </span>
            ))}
          </nav>
          <div className="relative">
            <Search size={13} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-neutral-400" />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter nama…"
              className="w-44 rounded-md border border-neutral-200 py-1 pr-2 pl-7 text-sm outline-none select-text focus:border-neutral-400"
            />
          </div>
          <DownloadMenu
            label={checked.size > 0 ? `Download (${checked.size})` : segments.length ? "Download folder" : "Download bucket"}
            onPick={startBulk}
          />
          <button
            onClick={fetchFirst}
            disabled={state.status === "loading"}
            title="Muat ulang (1 operasi List)"
            className="rounded p-1.5 text-neutral-500 hover:bg-neutral-100 disabled:opacity-40"
          >
            <RefreshCw size={15} className={state.status === "loading" ? "animate-spin" : ""} />
          </button>
        </div>

        {notice && (
          <div
            className={`flex items-center gap-2 border-b px-4 py-1.5 text-xs ${
              notice.ok ? "border-emerald-100 bg-emerald-50 text-emerald-800" : "border-red-100 bg-red-50 text-red-800"
            }`}
          >
            <span className="min-w-0 flex-1 truncate">{notice.text}</span>
            {notice.ok && (
              <Link to="/transfers" className="font-medium underline underline-offset-2">
                Lihat Transfers
              </Link>
            )}
            <button onClick={() => setNotice(null)} className="text-current opacity-60 hover:opacity-100">
              ✕
            </button>
          </div>
        )}

        {/* Column header */}
        <div className="grid grid-cols-[28px_1fr_100px_170px] items-center border-b border-neutral-100 px-4 py-1.5 text-xs font-medium text-neutral-500">
          <input
            type="checkbox"
            checked={allChecked}
            onChange={toggleAll}
            disabled={rows.length === 0}
            title="Pilih semua yang tampil"
            className="accent-neutral-800"
          />
          <span>Nama</span>
          <span className="text-right">Ukuran</span>
          <span className="pl-6">Diubah</span>
        </div>

        {/* Body */}
        {state.status === "loading" ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-sm text-neutral-500">
            <Loader2 size={15} className="animate-spin" /> Memuat…
          </div>
        ) : state.status === "error" ? (
          <div className="p-4">
            <p className="whitespace-pre-line rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{state.error}</p>
          </div>
        ) : rows.length === 0 ? (
          <div className="flex flex-1 items-center justify-center text-sm text-neutral-500">
            {filter ? "Tidak ada yang cocok dengan filter." : "Folder kosong."}
          </div>
        ) : (
          <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto">
            <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
              {virtualizer.getVirtualItems().map((v) => {
                const row = rows[v.index];
                return (
                  <div
                    key={v.key}
                    style={{ position: "absolute", top: 0, left: 0, right: 0, height: v.size, transform: `translateY(${v.start}px)` }}
                  >
                    <div
                      className={`flex h-full items-center pl-4 ${
                        checked.has(rowId(row)) || (row.type === "object" && selected?.key === row.key)
                          ? "bg-orange-50"
                          : "hover:bg-neutral-50"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked.has(rowId(row))}
                        onChange={() => toggleCheck(rowId(row))}
                        className="w-[28px] shrink-0 accent-neutral-800"
                        style={{ marginLeft: 0 }}
                      />
                      {row.type === "folder" ? (
                        <button
                          onClick={() => goPrefix(row.prefix)}
                          className="grid h-full min-w-0 flex-1 grid-cols-[1fr_100px_170px] items-center pr-4 text-left text-sm"
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <Folder size={15} className="shrink-0 fill-amber-100 text-amber-500" />
                            <span className="truncate">{row.name}</span>
                          </span>
                          <span className="text-right text-neutral-400">—</span>
                          <span className="pl-6 text-neutral-400">—</span>
                        </button>
                      ) : (
                        <button
                          title={row.key}
                          onClick={() => setSelected({ key: row.key, name: row.name })}
                          className="grid h-full min-w-0 flex-1 grid-cols-[1fr_100px_170px] items-center pr-4 text-left text-sm"
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <File size={15} className="shrink-0 text-neutral-400" />
                            <span className="truncate">{row.name}</span>
                          </span>
                          <span className="text-right text-neutral-600 tabular-nums">{formatBytes(row.size)}</span>
                          <span className="pl-6 text-neutral-500 tabular-nums">{formatDate(row.lastModified)}</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Footer */}
        {state.status === "ok" && (
          <div className="flex items-center gap-3 border-t border-neutral-200 px-4 py-2 text-xs text-neutral-500">
            <span>
              {state.data.folders.length.toLocaleString("id-ID")} folder ·{" "}
              {state.data.objects.length.toLocaleString("id-ID")} file
              {filter && ` · ${rows.length.toLocaleString("id-ID")} cocok`}
              {state.data.nextToken && " · masih ada lagi"}
            </span>
            {moreError && <span className="text-red-700">{moreError}</span>}
            {state.data.nextToken && (
              <button
                onClick={loadMore}
                disabled={loadingMore}
                className="ml-auto flex items-center gap-1.5 rounded-md border border-neutral-300 px-2.5 py-1 text-neutral-700 hover:bg-neutral-50 disabled:opacity-50"
              >
                {loadingMore && <Loader2 size={12} className="animate-spin" />}
                Muat berikutnya
              </button>
            )}
          </div>
        )}
      </div>
      {selected && (
        <FileDetail
          key={selected.key}
          accountId={location.accountId}
          bucket={location.bucket}
          objectKey={selected.key}
          name={selected.name}
          onClose={() => setSelected(null)}
        />
      )}
    </div>
  );
}

function Crumb({ label, onClick, current }: { label: string; onClick: () => void; current: boolean }) {
  return (
    <button
      onClick={onClick}
      disabled={current}
      className={`truncate rounded px-1 ${current ? "font-medium text-neutral-900" : "text-neutral-600 hover:bg-neutral-100"}`}
    >
      {label}
    </button>
  );
}

function DownloadMenu({ label, onPick }: { label: string; onPick: (mode: "folder" | "zip") => void }) {
  const [open, setOpen] = useState(false);
  const pick = (mode: "folder" | "zip") => {
    setOpen(false);
    onPick(mode);
  };
  return (
    <div className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1.5 rounded-md border border-neutral-300 px-2.5 py-1 text-sm hover:bg-neutral-50"
      >
        <Download size={14} />
        {label}
        <ChevronRight size={12} className={`text-neutral-400 transition-transform ${open ? "-rotate-90" : "rotate-90"}`} />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="absolute right-0 z-20 mt-1 w-56 overflow-hidden rounded-md border border-neutral-200 bg-white py-1 text-sm shadow-lg">
            <button onClick={() => pick("folder")} className="block w-full px-3 py-2 text-left hover:bg-neutral-50">
              Ke folder…
              <span className="block text-xs text-neutral-500">Struktur folder dipertahankan, file yang sama dilewati</span>
            </button>
            <button onClick={() => pick("zip")} className="block w-full px-3 py-2 text-left hover:bg-neutral-50">
              Sebagai ZIP…
              <span className="block text-xs text-neutral-500">Satu file .zip tanpa kompresi</span>
            </button>
          </div>
        </>
      )}
    </div>
  );
}
