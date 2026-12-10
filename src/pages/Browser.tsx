import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowRightLeft,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Copy,
  Database,
  Download,
  File,
  FileArchive,
  Folder,
  FolderDown,
  HardDrive,
  Link2,
  Loader2,
  MoreHorizontal,
  Plus,
  PencilLine,
  RefreshCw,
  Search,
  Tags,
  Trash2,
  Upload,
} from "lucide-react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { Menu, MenuItem as NativeItem, PredefinedMenuItem, Submenu } from "@tauri-apps/api/menu";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import PageHeader from "../components/PageHeader";
import FileDetail from "../components/FileDetail";
import ConflictConfirm, { type WriteVerb } from "../components/ConflictConfirm";
import DestinationPicker from "../components/DestinationPicker";
import DeleteConfirm from "../components/DeleteConfirm";
import RenameDialog from "../components/RenameDialog";
import MetadataDialog from "../components/MetadataDialog";
import QuickLook, { type LookItem } from "../components/QuickLook";
import { BucketConfirm, NewBucketDialog } from "../components/BucketDialogs";
import BucketSettings from "../components/BucketSettings";
import UploadLinkDialog from "../components/UploadLinkDialog";
import ServerForm from "../components/ServerForm";
import ServerView from "../components/ServerView";
import SortHeader from "../components/SortHeader";
import DateFilter from "../components/DateFilter";
import { describe, inRange, isActive, type DateRange } from "../lib/dateFilter";
import { sortRows, useSort } from "../lib/sort";
import { AccountDot, Button, EmptyState, IconButton, Notice, Spinner, cx } from "../components/ui";
import {
  api,
  errorMessage,
  type Account,
  type BucketList,
  type PlanSummary,
  type SearchResult,
  type Server,
  type SourceSet,
} from "../lib/api";
import {
  bucketCache,
  listingCache,
  listingKey,
  serverSession,
  session,
  type Listing,
  type Location,
  type ServerLocation,
} from "../lib/browseCache";
import { downloadBulk, downloadFile, type BulkDownload } from "../lib/download";
import { count, formatBytes, formatDate } from "../lib/format";
import { onWriteFinished, upsertJob } from "../lib/transfers";
import { useAccounts } from "../lib/useAccounts";
import { useServers } from "../lib/useServers";

function useMediaQuery(query: string) {
  const [match, setMatch] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setMatch(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, [query]);
  return match;
}

const ROW_HEIGHT = 32;
/** Name | size | modified. The date column hides when the list is narrower than 512px (container query). */
const COLS = "grid grid-cols-[minmax(0,1fr)_80px] @lg:grid-cols-[minmax(0,1fr)_88px_184px]";

type Load<T> = { status: "loading" } | { status: "error"; error: string } | { status: "ok"; data: T };

export default function Browser() {
  const { accounts, loading, error } = useAccounts();
  const { servers, loading: serversLoading, reload: reloadServers } = useServers();
  const [location, setLocation] = useState<Location | null>(session.location);
  const [serverLoc, setServerLoc] = useState<ServerLocation | null>(serverSession.location);

  const navigate = useCallback((l: Location) => {
    session.location = l;
    serverSession.location = null;
    setLocation(l);
    setServerLoc(null);
  }, []);
  const navigateServer = useCallback((l: ServerLocation) => {
    serverSession.location = l;
    session.location = null;
    setServerLoc(l);
    setLocation(null);
  }, []);

  const server = servers.find((s) => s.id === serverLoc?.serverId);
  useEffect(() => {
    if (!serversLoading && serverLoc && !server) {
      serverSession.location = null;
      setServerLoc(null);
    }
  }, [serversLoading, serverLoc, server]);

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
      <PageHeader title="Browser" />
      {error && (
        <Notice tone="error" className="m-4">
          {error}
        </Notice>
      )}
      {!loading && !serversLoading && accounts.length === 0 && servers.length === 0 ? (
        <section className="p-8">
          <EmptyState title="No accounts yet">
            <Link to="/accounts" className="font-medium text-brand-ink hover:underline">
              Add an R2 account
            </Link>{" "}
            to start browsing, or{" "}
            <Link to="/accounts" className="font-medium text-brand-ink hover:underline">
              a server
            </Link>{" "}
            you reach over SSH
          </EmptyState>
        </section>
      ) : (
        <div className="flex min-h-0 flex-1">
          <AccountTree
            accounts={accounts}
            location={location}
            onSelect={navigate}
            servers={servers}
            serverLoc={serverLoc}
            onSelectServer={(id) => navigateServer({ serverId: id, path: "" })}
            onServersChanged={reloadServers}
            onBucketGone={(accountId, bucket) => {
              if (session.location?.accountId === accountId && session.location.bucket === bucket) {
                session.location = null;
                setLocation(null);
              }
            }}
          />
          <div className="flex min-w-0 flex-1 bg-surface">
            {serverLoc && server ? (
              <ServerView
                key={server.id + server.updatedAt}
                server={server}
                path={serverLoc.path}
                onNavigate={(path) => navigateServer({ serverId: server.id, path })}
              />
            ) : location && account ? (
              <ObjectView
                key={listingKey(location)}
                account={account}
                accounts={accounts}
                location={location}
                onNavigate={navigate}
              />
            ) : (
              <div className="flex flex-1 items-center justify-center text-sm text-fg-3">
                Select a bucket or server on the left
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

type BucketDialog =
  | { kind: "new"; account: Account }
  | { kind: "empty" | "delete" | "settings"; account: Account; bucket: string };

function AccountTree({
  accounts,
  location,
  onSelect,
  onBucketGone,
  servers,
  serverLoc,
  onSelectServer,
  onServersChanged,
}: {
  accounts: Account[];
  location: Location | null;
  onSelect: (l: Location) => void;
  servers: Server[];
  serverLoc: ServerLocation | null;
  onSelectServer: (id: string) => void;
  onServersChanged: () => void;
  /** A bucket was deleted; leave it if it's open. */
  onBucketGone: (accountId: string, bucket: string) => void;
}) {
  const [dialog, setDialog] = useState<BucketDialog | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [serverForm, setServerForm] = useState<{ server?: Server } | null>(null);
  /** Bucket jobs started here: job id → what to refresh when it ends. */
  const bucketJobs = useRef(new Map<string, { accountId: string; bucket: string; deleted: boolean }>());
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

  // When a bucket delete finishes, the bucket list changes; an emptied bucket only loses its listings.
  const goneRef = useRef(onBucketGone);
  goneRef.current = onBucketGone;
  useEffect(
    () =>
      onWriteFinished((job) => {
        const b = bucketJobs.current.get(job.id);
        if (!b) return;
        bucketJobs.current.delete(job.id);
        for (const k of listingCache.keys()) if (k.startsWith(`${b.accountId}\u0000${b.bucket}\u0000`)) listingCache.delete(k);
        if (b.deleted && job.status === "done") {
          goneRef.current(b.accountId, b.bucket);
          load(b.accountId, true);
          setNote(`Bucket ${b.bucket} deleted`);
        }
      }),
    [load],
  );

  async function accountMenu(e: React.MouseEvent, a: Account) {
    e.preventDefault();
    const menu = await Menu.new({
      items: [
        await NativeItem.new({ text: "New bucket…", action: () => setDialog({ kind: "new", account: a }) }),
        await NativeItem.new({ text: "Reload bucket list", action: () => load(a.id, true) }),
      ],
    });
    await menu.popup();
  }

  async function bucketMenu(e: React.MouseEvent, a: Account, bucket: string) {
    e.preventDefault();
    const menu = await Menu.new({
      items: [
        await NativeItem.new({ text: "Open", action: () => onSelect({ accountId: a.id, bucket, prefix: "" }) }),
        await NativeItem.new({ text: "Settings…", action: () => setDialog({ kind: "settings", account: a, bucket }) }),
        await PredefinedMenuItem.new({ item: "Separator" }),
        await NativeItem.new({ text: "Empty bucket…", action: () => setDialog({ kind: "empty", account: a, bucket }) }),
        await NativeItem.new({ text: "Delete bucket…", action: () => setDialog({ kind: "delete", account: a, bucket }) }),
      ],
    });
    await menu.popup();
  }

  async function serverMenu(e: React.MouseEvent, s: Server) {
    e.preventDefault();
    const menu = await Menu.new({
      items: [
        await NativeItem.new({ text: "Open", action: () => onSelectServer(s.id) }),
        await NativeItem.new({ text: "Edit server…", action: () => setServerForm({ server: s }) }),
      ],
    });
    await menu.popup();
  }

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
    <aside className="w-56 shrink-0 overflow-auto border-r border-line bg-sunken px-2 py-3 xl:w-64">
      {note && (
        <Notice tone="ok" className="mb-2" onClose={() => setNote(null)}>
          {note}
        </Notice>
      )}
      {accounts.map((a) => {
        const open = expanded.has(a.id);
        const state = buckets[a.id];
        return (
          <div key={a.id} className="mb-1">
            <div className="group flex items-center gap-0.5">
              <button
                onClick={() => toggle(a.id)}
                onContextMenu={(e) => accountMenu(e, a)}
                aria-expanded={open}
                className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-sm font-medium transition-colors duration-150 ease-out hover:bg-raised"
              >
                <ChevronRight
                  size={14}
                  className={cx("shrink-0 text-fg-3 transition-transform duration-150 ease-out", open && "rotate-90")}
                />
                <AccountDot color={a.color} />
                <span className="truncate">{a.name}</span>
              </button>
              <IconButton
                size="sm"
                label={`New bucket in ${a.name}`}
                onClick={() => setDialog({ kind: "new", account: a })}
                className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
              >
                <Plus size={14} />
              </IconButton>
              {open && state?.status !== "loading" && (
                <IconButton
                  size="sm"
                  label="Reload bucket list"
                  onClick={() => load(a.id, true)}
                  className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                >
                  <RefreshCw size={14} />
                </IconButton>
              )}
            </div>

            {open && (
              <div className="mt-0.5 space-y-0.5">
                {state?.status === "loading" && (
                  <p className="flex h-8 items-center gap-2 pl-8 text-xs text-fg-3">
                    <Loader2 size={14} className="animate-spin" /> Loading buckets
                  </p>
                )}
                {state?.status === "error" && <p className="py-1 pr-2 pl-8 text-xs text-danger-ink">{state.error}</p>}
                {state?.status === "ok" && state.data.buckets.length === 0 && (
                  <p className="flex h-8 items-center pl-8 text-xs text-fg-3">No buckets</p>
                )}
                {state?.status === "ok" &&
                  state.data.buckets.map((b) => {
                    const active = location?.accountId === a.id && location.bucket === b.name;
                    return (
                      <div key={b.name} className="group flex items-center gap-0.5">
                        <button
                          onClick={() => onSelect({ accountId: a.id, bucket: b.name, prefix: "" })}
                          onContextMenu={(e) => bucketMenu(e, a, b.name)}
                          aria-current={active ? "page" : undefined}
                          className={cx(
                            "flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md pr-2 pl-8 text-left text-sm transition-colors duration-150 ease-out",
                            active
                              ? "bg-surface font-medium text-fg shadow-[0_1px_2px_rgba(0,0,0,0.05)] ring-1 ring-line"
                              : "text-fg-2 hover:bg-raised hover:text-fg",
                          )}
                        >
                          <Database size={14} className="shrink-0 text-fg-3" />
                          <span className="truncate">{b.name}</span>
                        </button>
                        <IconButton
                          size="sm"
                          label={`More for ${b.name}`}
                          onClick={(e) => bucketMenu(e, a, b.name)}
                          className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                        >
                          <MoreHorizontal size={14} />
                        </IconButton>
                      </div>
                    );
                  })}
                {state?.status === "ok" && state.data.source === "manual" && (
                  <p className="pt-1 pr-2 pl-8 text-xs text-fg-3">Bucket-scoped token: buckets set manually</p>
                )}
              </div>
            )}
          </div>
        );
      })}
      <div className="group mt-4 flex h-8 items-center gap-0.5 pl-2">
        <span className="flex-1 text-xs font-medium text-fg-3">Servers</span>
        <IconButton
          size="sm"
          label="Add server"
          onClick={() => setServerForm({})}
          className={cx(servers.length > 0 && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100")}
        >
          <Plus size={14} />
        </IconButton>
      </div>
      {servers.length === 0 && (
        <button
          onClick={() => setServerForm({})}
          className="flex h-8 w-full items-center rounded-md px-2 text-left text-xs text-fg-3 hover:bg-raised hover:text-fg-2"
        >
          Add a server you reach over SSH
        </button>
      )}
      {servers.map((s) => {
        const active = serverLoc?.serverId === s.id;
        return (
          <div key={s.id} className="group mb-0.5 flex items-center gap-0.5">
            <button
              onClick={() => onSelectServer(s.id)}
              onContextMenu={(e) => serverMenu(e, s)}
              aria-current={active ? "page" : undefined}
              title={`${s.username}@${s.host}`}
              className={cx(
                "flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-sm transition-colors duration-150 ease-out",
                active
                  ? "bg-surface font-medium text-fg shadow-[0_1px_2px_rgba(0,0,0,0.05)] ring-1 ring-line"
                  : "font-medium hover:bg-raised",
              )}
            >
              <HardDrive size={14} className="shrink-0 text-fg-3" />
              <AccountDot color={s.color} />
              <span className="truncate">{s.name}</span>
            </button>
            <IconButton
              size="sm"
              label={`More for ${s.name}`}
              onClick={(e) => serverMenu(e, s)}
              className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
            >
              <MoreHorizontal size={14} />
            </IconButton>
          </div>
        );
      })}
      {serverForm && (
        <ServerForm
          server={serverForm.server}
          onClose={() => setServerForm(null)}
          onSaved={(s) => {
            setServerForm(null);
            onServersChanged();
            if (!serverForm.server) onSelectServer(s.id);
          }}
        />
      )}
      {dialog?.kind === "new" && (
        <NewBucketDialog
          account={dialog.account}
          onCancel={() => setDialog(null)}
          onCreated={(name) => {
            const id = dialog.account.id;
            setDialog(null);
            setNote(`Bucket ${name} created`);
            if (!expanded.has(id)) toggle(id);
            load(id, true);
            onSelect({ accountId: id, bucket: name, prefix: "" });
          }}
        />
      )}
      {dialog?.kind === "settings" && (
        <BucketSettings account={dialog.account} bucket={dialog.bucket} onClose={() => setDialog(null)} />
      )}
      {(dialog?.kind === "empty" || dialog?.kind === "delete") && (
        <BucketConfirm
          account={dialog.account}
          bucket={dialog.bucket}
          mode={dialog.kind}
          onCancel={() => setDialog(null)}
          onStarted={(job) => {
            bucketJobs.current.set(job.id, {
              accountId: dialog.account.id,
              bucket: dialog.bucket,
              deleted: dialog.kind === "delete",
            });
            upsertJob(job);
            setDialog(null);
            setNote(`${job.label}. Progress in Transfers`);
          }}
        />
      )}
    </aside>
  );
}

// ---------------------------------------------------------------------------
// Right panel: folder / object listing
// ---------------------------------------------------------------------------

/** Folder just left with Backspace, so the parent's cursor starts on it. */
let cameFrom: string | null = null;

type Row =
  | { type: "folder"; name: string; prefix: string }
  | { type: "object"; name: string; key: string; size: number; lastModified: number | null };

function ObjectView({
  account,
  accounts,
  location,
  onNavigate,
}: {
  account: Account;
  accounts: Account[];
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
  const [dates, setDates] = useState<DateRange | null>(null);
  /** Search below this folder; while set, the list shows its matches instead of the folder. */
  const [search, setSearch] = useState<{ query: string; result: SearchResult } | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  async function runSearch(query: string, opts: { more?: boolean; refresh?: boolean } = {}) {
    if (!query.trim()) return;
    setSearching(true);
    setSearchError(null);
    try {
      const result = await api.searchObjects(
        location.accountId,
        location.bucket,
        location.prefix,
        query,
        opts.more,
        opts.refresh,
      );
      setSearch({ query, result });
      setChecked(new Set());
    } catch (e) {
      setSearchError(errorMessage(e));
    } finally {
      setSearching(false);
    }
  }

  // While searching, typing searches the index again (free once it's built).
  const searchActive = search !== null;
  useEffect(() => {
    if (!searchActive) return;
    if (!filter.trim()) {
      setSearch(null);
      return;
    }
    const t = setTimeout(() => runSearch(filter), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, searchActive]);
  const [selected, setSelected] = useState<{ key: string; name: string } | null>(null);
  /** Checked object keys and folder prefixes, for bulk download. */
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [starting, setStarting] = useState(false);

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
      const page = await api.listObjects(location.accountId, location.bucket, location.prefix, state.data.nextToken);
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

  const { sort, toggle: toggleSort } = useSort();
  const rows = useMemo<Row[]>(() => {
    const file = (o: Omit<Extract<Row, { type: "object" }>, "type">): Row => ({ type: "object", ...o });
    const when = (o: { lastModified: number | null }) => inRange(o.lastModified, dates);
    if (search) return sortRows([], search.result.matches.filter(when).map(file), sort);
    if (state.status !== "ok") return [];
    const q = filter.trim().toLowerCase();
    const match = (n: string) => !q || n.toLowerCase().includes(q);
    return sortRows(
      state.data.folders.filter((f) => match(f.name)).map((f): Row => ({ type: "folder", name: f.name, prefix: f.prefix })),
      state.data.objects.filter((o) => match(o.name) && when(o)).map(file),
      sort,
    );
  }, [state, filter, search, sort, dates]);

  const rowId = (r: Row) => (r.type === "folder" ? r.prefix : r.key);
  function toggleCheck(id: string) {
    setChecked((c) => {
      const n = new Set(c);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }
  const allChecked = rows.length > 0 && rows.every((r) => checked.has(rowId(r)));
  function toggleAll() {
    setChecked(allChecked ? new Set() : new Set(rows.map(rowId)));
  }

  const segments = location.prefix.split("/").filter(Boolean);
  const prefixAt = (i: number) =>
    segments
      .slice(0, i + 1)
      .map((s) => `${s}/`)
      .join("");
  const goPrefix = (prefix: string) => onNavigate({ ...location, prefix });
  const parentPrefix = segments.length
    ? segments
        .slice(0, -1)
        .map((s) => `${s}/`)
        .join("")
    : null;

  /** `sel` overrides the checked set (a right-click acts before React re-renders). */
  function bulkParams(sel?: string[]): BulkDownload {
    const base = { accountId: location.accountId, bucket: location.bucket };
    const picked = sel ?? [...checked];
    if (picked.length > 0) {
      const selections = picked;
      const single = selections.length === 1 ? selections[0].slice(location.prefix.length).replace(/\/$/, "") : null;
      return {
        ...base,
        basePrefix: location.prefix,
        selections,
        // Always inside a folder named after where they came from, so picked files never
        // land loose in (and overwrite files of) the chosen folder, e.g. a home folder.
        wrap: segments[segments.length - 1] ?? location.bucket,
        label: single ?? `${count(selections.length, "item")} from ${location.bucket}/${location.prefix}`,
        // A search match can be a path below this folder; a file name can't hold "/".
        zipName: single?.replace(/\//g, "-") ?? `${segments[segments.length - 1] ?? location.bucket}-${selections.length}-items`,
      };
    }
    if (segments.length === 0) {
      return {
        ...base,
        basePrefix: "",
        selections: [""],
        wrap: location.bucket,
        label: `${location.bucket} (whole bucket)`,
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

  async function startBulk(mode: "folder" | "zip", sel?: string[]) {
    setNotice(null);
    setStarting(true);
    try {
      const job = await downloadBulk(mode, bulkParams(sel));
      if (job) {
        setChecked(new Set());
        setNotice({ ok: true, text: `Added to queue: ${job.label}` });
      }
    } catch (e) {
      setNotice({ ok: false, text: errorMessage(e) });
    } finally {
      setStarting(false);
    }
  }

  // --- Upload -------------------------------------------------------------
  const [checking, setChecking] = useState(false);
  /** A checked plan with conflicts, waiting for Replace / Skip / Cancel. */
  const [confirm, setConfirm] = useState<{ plan: PlanSummary; verb: WriteVerb; target: string } | null>(null);
  const [picking, setPicking] = useState<"copy" | "move" | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  /** Keys and folders whose metadata is being edited. */
  const [editingMeta, setEditingMeta] = useState<string[] | null>(null);
  /** Folder an upload link is being made for. */
  const [uploadLink, setUploadLink] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<{ plan: PlanSummary; names: string[] } | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const target = `${location.bucket}/${location.prefix}`;

  async function launch(plan: PlanSummary, replace: boolean) {
    const job = await api.startPlan(plan.id, replace);
    upsertJob(job);
    const rejected = plan.rejectedCount > 0 ? `. ${count(plan.rejectedCount, "item")} can't be uploaded` : "";
    setNotice({ ok: true, text: `Added to queue: ${job.label}${rejected}` });
  }

  async function beginUpload(set: SourceSet) {
    if (checking || confirm) return;
    setNotice(null);
    setChecking(true);
    try {
      const plan = await api.planUpload(set.token, location.accountId, location.bucket, location.prefix);
      if (plan.files === 0) {
        setNotice({ ok: false, text: plan.rejected[0] ?? "Nothing to upload, the folder is empty" });
      } else if (plan.existingCount > 0) {
        setConfirm({ plan, verb: "upload", target });
      } else {
        await launch(plan, false);
      }
    } catch (e) {
      setNotice({ ok: false, text: errorMessage(e) });
    } finally {
      setChecking(false);
    }
  }

  async function decide(choice: "replace" | "skip" | "cancel") {
    if (!confirm) return;
    if (choice === "cancel") {
      api.discardPlan(confirm.plan.id).catch(() => {});
      setConfirm(null);
      return;
    }
    setConfirmBusy(true);
    try {
      await launch(confirm.plan, choice === "replace");
      if (confirm.verb !== "upload") setChecked(new Set());
    } catch (e) {
      setNotice({ ok: false, text: errorMessage(e) });
    } finally {
      setConfirmBusy(false);
      setConfirm(null);
    }
  }

  async function pickUpload(folder: boolean) {
    try {
      const set = await api.pickUploadSources(folder);
      if (set) await beginUpload(set);
    } catch (e) {
      setNotice({ ok: false, text: errorMessage(e) });
    }
  }

  // Files dropped on the window arrive from Rust as a token; the latest handler wins.
  const beginRef = useRef(beginUpload);
  beginRef.current = beginUpload;
  useEffect(() => {
    const unlisten = listen<SourceSet>("files-dropped", (e) => beginRef.current(e.payload));
    const unDrag = getCurrentWebview().onDragDropEvent((e) => {
      const t = e.payload.type;
      setDragging(t === "enter" || t === "over");
    });
    return () => {
      unlisten.then((f) => f());
      unDrag.then((f) => f());
    };
  }, []);

  // Reload this folder once an upload, copy or move changes it (one List operation).
  useEffect(
    () =>
      onWriteFinished((job) => {
        const t = job.target;
        const intoHere = t && t.accountId === location.accountId && t.bucket === location.bucket && t.prefix === location.prefix;
        const movedFromHere =
          (job.mode === "move" || job.mode === "rename" || job.mode === "delete") &&
          job.accountId === location.accountId &&
          job.bucket === location.bucket;
        if (intoHere || movedFromHere) fetchFirst();
      }),
    [location.accountId, location.bucket, location.prefix, fetchFirst],
  );

  // --- Copy and move ------------------------------------------------------
  async function planCopy(mode: "copy" | "move", dest: Location) {
    setPlanning(true);
    setNotice(null);
    const selections = [...checked];
    const single = selections.length === 1 ? selections[0].slice(location.prefix.length).replace(/\/$/, "") : null;
    try {
      const plan = await api.planCopy({
        mode,
        srcAccountId: location.accountId,
        srcBucket: location.bucket,
        basePrefix: location.prefix,
        selections,
        dstAccountId: dest.accountId,
        dstBucket: dest.bucket,
        dstPrefix: dest.prefix,
        label: single ?? `${count(selections.length, "item")} from ${location.bucket}/${location.prefix}`,
      });
      setPicking(null);
      const destText = `${dest.bucket}/${dest.prefix}`;
      if (plan.files === 0) {
        setNotice({ ok: false, text: plan.rejected[0] ?? "Nothing to copy, the selected folders are empty" });
      } else if (plan.existingCount > 0) {
        setConfirm({ plan, verb: mode, target: destText });
      } else {
        await launch(plan, false);
        setChecked(new Set());
      }
    } catch (e) {
      setPicking(null);
      setNotice({ ok: false, text: errorMessage(e) });
    } finally {
      setPlanning(false);
    }
  }

  async function planDelete(sel?: string[]) {
    setPlanning(true);
    setNotice(null);
    const selections = sel ?? [...checked];
    const names = selections.map((s) => s.slice(location.prefix.length));
    try {
      const label =
        names.length === 1
          ? `Delete ${names[0].replace(/\/$/, "")}`
          : `Delete ${count(names.length, "item")} from ${location.bucket}/${location.prefix}`;
      const plan = await api.planDelete(location.accountId, location.bucket, location.prefix, selections, label);
      setDeleting({ plan, names });
    } catch (e) {
      setNotice({ ok: false, text: errorMessage(e) });
    } finally {
      setPlanning(false);
    }
  }

  async function confirmDelete(go: boolean) {
    if (!deleting) return;
    if (!go) {
      api.discardPlan(deleting.plan.id).catch(() => {});
      setDeleting(null);
      return;
    }
    setDeleteBusy(true);
    try {
      await launch(deleting.plan, false);
      setChecked(new Set());
      setSelected(null);
    } catch (e) {
      setNotice({ ok: false, text: errorMessage(e) });
    } finally {
      setDeleteBusy(false);
      setDeleting(null);
    }
  }

  // --- Right-click menu ---------------------------------------------------
  async function copyText(text: string, done: string) {
    try {
      await writeText(text);
      setNotice({ ok: true, text: done });
    } catch (e) {
      setNotice({ ok: false, text: errorMessage(e) });
    }
  }

  async function shareLink(key: string, secs: number, span: string) {
    try {
      const url = await api.createShareLink(location.accountId, location.bucket, key, secs);
      await copyText(url, `Link copied, works for ${span}`);
    } catch (e) {
      setNotice({ ok: false, text: errorMessage(e) });
    }
  }

  /** Native menu for a row (or the empty area when `row` is null). */
  async function openMenu(e: React.MouseEvent, row: Row | null) {
    e.preventDefault();
    e.stopPropagation();
    const sep = () => PredefinedMenuItem.new({ item: "Separator" });
    const item = (text: string, action: () => void, enabled = true) => NativeItem.new({ text, action, enabled });
    let items;
    if (!row) {
      items = [
        await item("Upload files…", () => pickUpload(false), !checking),
        await item("Upload folder…", () => pickUpload(true), !checking),
        await item("Create upload link…", () => setUploadLink(location.prefix)),
        await sep(),
        await item("Select all", () => setChecked(new Set(rows.map(rowId))), rows.length > 0),
        await item("Reload", () => fetchFirst()),
      ];
    } else {
      const id = rowId(row);
      // Right-click on a checked row acts on the whole selection, otherwise on that row alone.
      const sel = checked.has(id) ? [...checked] : [id];
      if (!checked.has(id)) setChecked(new Set(sel));
      const many = sel.length > 1;
      const head = [];
      if (many) {
        head.push(
          await item("Download to folder…", () => startBulk("folder", sel)),
          await item("Download as ZIP…", () => startBulk("zip", sel)),
        );
      } else if (row.type === "folder") {
        head.push(
          await item("Open", () => goPrefix(row.prefix)),
          await sep(),
          await item("Download to folder…", () => startBulk("folder", sel)),
          await item("Download as ZIP…", () => startBulk("zip", sel)),
          await item("Copy path", () => copyText(row.prefix, "Path copied")),
          await item("Create upload link…", () => setUploadLink(row.prefix)),
        );
      } else {
        const links = await Submenu.new({
          text: "Copy download link",
          items: [
            await item("Works for 1 hour", () => shareLink(row.key, 3600, "1 hour")),
            await item("Works for 1 day", () => shareLink(row.key, 86400, "1 day")),
            await item("Works for 7 days", () => shareLink(row.key, 7 * 86400, "7 days")),
          ],
        });
        head.push(
          await item("Show details", () => setSelected({ key: row.key, name: row.name })),
          await sep(),
          await item("Download…", () =>
            downloadFile(location.accountId, location.bucket, row.key, row.name)
              .then((job) => job && setNotice({ ok: true, text: `Added to queue: ${job.label}` }))
              .catch((err) => setNotice({ ok: false, text: errorMessage(err) })),
          ),
          links,
          await item("Copy path", () => copyText(row.key, "Path copied")),
        );
      }
      items = [
        ...head,
        await sep(),
        await item("Copy to…", () => setPicking("copy")),
        await item("Move to…", () => setPicking("move")),
        ...(many ? [] : [await item("Rename…", () => setRenaming(id))]),
        await item("Edit metadata…", () => setEditingMeta(sel)),
        await sep(),
        await item(many ? `Delete ${count(sel.length, "item")}…` : "Delete…", () => planDelete(sel), !planning),
      ];
    }
    const menu = await Menu.new({ items });
    await menu.popup();
  }

  // --- Large preview ----------------------------------------------------
  const files = useMemo<LookItem[]>(
    () => rows.flatMap((r) => (r.type === "object" ? [{ key: r.key, name: r.name, size: r.size }] : [])),
    [rows],
  );
  /** Index into `files` shown in the full-window viewer. */
  const [look, setLook] = useState<number | null>(null);
  const openLook = (key: string) => {
    const i = files.findIndex((f) => f.key === key);
    if (i >= 0) setLook(i);
  };
  // Space on the selected file opens it large, unless the user is typing or a dialog is open.
  useEffect(() => {
    if (!selected || look !== null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== " " || e.repeat) return;
      const el = document.activeElement;
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return;
      if (document.querySelector("[role=dialog]")) return;
      e.preventDefault();
      openLook(selected.key);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const wide = useMediaQuery("(min-width: 1280px)");
  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setSelected(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected]);
  const detail = selected && (
    <FileDetail
      key={selected.key}
      accountId={location.accountId}
      bucket={location.bucket}
      objectKey={selected.key}
      name={selected.name}
      onEditMetadata={() => setEditingMeta([selected.key])}
      onOpenLarge={() => openLook(selected.key)}
      onClose={() => setSelected(null)}
    />
  );

  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
  });

  // --- Keyboard cursor ---------------------------------------------------
  // Up/Down move through the rows (a file opens in the detail panel), Enter opens
  // a folder or shows a file large, Backspace or Cmd/Ctrl+Up goes to the parent.
  const [cursor, setCursor] = useState<string | null>(() => {
    const from = cameFrom;
    cameFrom = null;
    return from;
  });
  // Scroll the folder we came back from into view once the rows are in.
  const cursorShown = useRef(false);
  useEffect(() => {
    if (cursorShown.current || !cursor || !rows.length) return;
    cursorShown.current = true;
    const i = rows.findIndex((r) => rowId(r) === cursor);
    if (i >= 0) virtualizer.scrollToIndex(i, { align: "auto" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);
  const moveTo = (i: number) => {
    const row = rows[i];
    if (!row) return;
    setCursor(rowId(row));
    setSelected(row.type === "object" ? { key: row.key, name: row.name } : null);
    virtualizer.scrollToIndex(i, { align: "auto" });
  };
  useEffect(() => {
    if (look !== null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey) return;
      const el = document.activeElement;
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return;
      if (el instanceof HTMLElement && el.isContentEditable) return;
      if (document.querySelector("[role=dialog]")) return;
      const mod = e.metaKey || e.ctrlKey;
      // The row the keyboard is on: the cursor, else the file open in the panel.
      const current = rows.findIndex((r) => rowId(r) === (cursor ?? selected?.key));
      if ((e.key === "Backspace" && !mod) || (e.key === "ArrowUp" && mod)) {
        if (search || parentPrefix === null) return;
        cameFrom = location.prefix;
        goPrefix(parentPrefix);
      } else if (mod) {
        return;
      } else if (e.key === "ArrowDown") {
        moveTo(current < 0 ? 0 : Math.min(current + 1, rows.length - 1));
      } else if (e.key === "ArrowUp") {
        moveTo(current < 0 ? 0 : Math.max(current - 1, 0));
      } else if (e.key === "Home") {
        moveTo(0);
      } else if (e.key === "End") {
        moveTo(rows.length - 1);
      } else if (e.key === "Enter" && current >= 0) {
        const row = rows[current];
        if (row.type === "folder") goPrefix(row.prefix);
        else openLook(row.key);
      } else {
        return;
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Breadcrumb: bucket › … › last two folders when the path is deep.
  const crumbs: { label: string; prefix: string | null }[] = [
    { label: location.bucket, prefix: "" },
    ...segments.map((s, i) => ({ label: s, prefix: prefixAt(i) })),
  ];
  const shownCrumbs = crumbs.length > 4 ? [crumbs[0], { label: "…", prefix: null }, ...crumbs.slice(-2)] : crumbs;

  const downloadLabel =
    checked.size > 0 ? `Download ${count(checked.size, "item")}` : segments.length ? "Download folder" : "Download bucket";

  return (
    <div className="relative flex min-w-0 flex-1">
      <div className="@container flex min-w-0 flex-1 flex-col">
        {/* Toolbar */}
        {/* Toolbar: one row when wide; path on top and actions below when narrow. */}
        <div className="flex shrink-0 flex-wrap items-center gap-x-1 gap-y-2 border-b border-line px-3 py-2">
          <div className="flex min-w-0 flex-1 basis-full items-center @2xl:basis-0">
            <IconButton
              label="Up one folder"
              onClick={() => parentPrefix !== null && goPrefix(parentPrefix)}
              disabled={parentPrefix === null}
            >
              <ArrowUp size={16} />
            </IconButton>
            <nav aria-label="Location" className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden px-1 text-sm">
              <span className="hidden shrink-0 items-center gap-1.5 text-fg-3 @3xl:flex">
                <AccountDot color={account.color} />
                <span className="max-w-32 truncate">{account.name}</span>
                <ChevronRight size={14} className="text-fg-3/60" />
              </span>
              {shownCrumbs.map((c, i) => {
                const last = i === shownCrumbs.length - 1;
                return (
                  <span key={i} className={cx("flex items-center gap-0.5", last ? "max-w-[60%] min-w-0 shrink-0" : "min-w-0 shrink")}>
                    {i > 0 && <ChevronRight size={14} className="shrink-0 text-fg-3/60" />}
                    {c.prefix === null ? (
                      <span className="px-1 text-fg-3" title={location.prefix}>
                        …
                      </span>
                    ) : (
                      <button
                        onClick={() => goPrefix(c.prefix!)}
                        disabled={last}
                        title={c.label}
                        className={cx(
                          "truncate rounded-md px-1 py-0.5 transition-colors duration-150 ease-out",
                          last ? "font-medium text-fg" : "text-fg-2 hover:bg-raised hover:text-fg",
                        )}
                      >
                        {c.label}
                      </button>
                    )}
                  </span>
                );
              })}
            </nav>
          </div>
          <div className="flex w-full items-center gap-1 @2xl:w-auto">
            <label className="relative min-w-0 flex-1 @2xl:flex-none">
              <span className="sr-only">Filter by name</span>
              <Search size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-fg-3" />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && filter.trim()) runSearch(filter);
                  if (e.key === "Escape") setFilter("");
                }}
                placeholder="Filter"
                className="h-7 w-full rounded-md border border-line-strong bg-surface pr-2 pl-8 text-sm outline-none select-text placeholder:text-fg-3 focus:border-brand-ink focus:ring-3 focus:ring-brand/20 @2xl:w-24 @4xl:w-36 @5xl:w-44"
              />
            </label>
            <DateFilter value={dates} onChange={setDates} />
            {checked.size > 0 && (
              <ActionMenu
                label="Actions"
                compact
                icon={<MoreHorizontal size={16} />}
                badge={checked.size}
                busy={planning}
                items={[
                  {
                    icon: <Copy size={16} />,
                    title: "Copy to…",
                    description: "To another folder, bucket or account",
                    onClick: () => setPicking("copy"),
                  },
                  {
                    icon: <ArrowRightLeft size={16} />,
                    title: "Move to…",
                    description: "Copies, then deletes the originals",
                    onClick: () => setPicking("move"),
                  },
                  ...(checked.size === 1
                    ? [
                        {
                          icon: <PencilLine size={16} />,
                          title: "Rename…",
                          description: "Copies to the new name inside R2, then deletes the original",
                          onClick: () => setRenaming([...checked][0]),
                        },
                      ]
                    : []),
                  {
                    icon: <Tags size={16} />,
                    title: "Edit metadata…",
                    description: "Content-Type, Cache-Control and custom metadata",
                    onClick: () => setEditingMeta([...checked]),
                  },
                  {
                    icon: <Trash2 size={16} />,
                    title: "Delete…",
                    description: "Asks first. Deletes can't be undone",
                    onClick: () => planDelete(),
                  },
                ]}
              />
            )}
            <ActionMenu
              label="Upload"
              compact
              icon={<Upload size={16} />}
              busy={checking}
              items={[
                {
                  icon: <File size={16} />,
                  title: "Files…",
                  description: `Upload to ${target}`,
                  onClick: () => pickUpload(false),
                },
                {
                  icon: <Folder size={16} />,
                  title: "Folder…",
                  description: "Keeps the folder and everything inside it",
                  onClick: () => pickUpload(true),
                },
                {
                  icon: <Link2 size={16} />,
                  title: "Upload link…",
                  description: "Someone else uploads a file here from a browser",
                  onClick: () => setUploadLink(location.prefix),
                },
              ]}
            />
            <ActionMenu
              label={downloadLabel}
              compact={checked.size > 0}
              icon={<Download size={16} />}
              badge={checked.size}
              busy={starting}
              items={[
                {
                  icon: <FolderDown size={16} />,
                  title: "To folder…",
                  description: "Keeps the folder structure, skips files that are already the same",
                  onClick: () => startBulk("folder"),
                },
                {
                  icon: <FileArchive size={16} />,
                  title: "As ZIP…",
                  description: "One uncompressed .zip file",
                  onClick: () => startBulk("zip"),
                },
              ]}
            />
            <IconButton
              label="Reload (1 List operation)"
              onClick={fetchFirst}
              disabled={state.status === "loading" || loadingMore}
            >
              <RefreshCw size={16} className={state.status === "loading" ? "animate-spin" : ""} />
            </IconButton>
          </div>
        </div>

        {/* Everything below the toolbar; the narrow-window file drawer floats inside this area
            so the toolbar (filter, Download, refresh) stays usable. */}
        <div className="relative flex min-h-0 flex-1 flex-col">
          {notice && (
            <Notice
              tone={notice.ok ? "ok" : "error"}
              onClose={() => setNotice(null)}
              className="animate-fade mx-3 mt-2"
              action={
                notice.ok && (
                  <Link to="/transfers" className="shrink-0 font-medium underline underline-offset-2">
                    View transfers
                  </Link>
                )
              }
            >
              <span className="block truncate">{notice.text}</span>
            </Notice>
          )}

          {(dragging || checking) && (
            <div className="animate-fade pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-xl border-2 border-dashed border-brand bg-surface/90">
              <div className="flex items-center gap-2 text-sm text-fg-2">
                {checking ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} className="text-brand-ink" />}
                {checking ? (
                  "Checking files…"
                ) : (
                  <span>
                    Drop to upload to <span className="font-mono text-fg">{target}</span>
                  </span>
                )}
              </div>
            </div>
          )}
          {picking && (
            <DestinationPicker
              mode={picking}
              itemCount={checked.size}
              source={location}
              accounts={accounts}
              busy={planning}
              onPick={(dest) => planCopy(picking, dest)}
              onCancel={() => setPicking(null)}
            />
          )}
          {uploadLink !== null && (
            <UploadLinkDialog
              accountId={location.accountId}
              bucket={location.bucket}
              prefix={uploadLink}
              onClose={() => setUploadLink(null)}
            />
          )}
          {renaming && (
            <RenameDialog
              accountId={location.accountId}
              bucket={location.bucket}
              itemKey={renaming}
              onStarted={(job) => {
                upsertJob(job);
                setRenaming(null);
                setChecked(new Set());
                setSelected(null);
                setNotice({ ok: true, text: `Added to queue: ${job.label}` });
              }}
              onCancel={() => setRenaming(null)}
            />
          )}
          {look !== null && files[look] && (
            <QuickLook
              accountId={location.accountId}
              bucket={location.bucket}
              items={files}
              index={look}
              onIndex={setLook}
              onClose={() => {
                // The detail panel follows the file the viewer ended on.
                const f = files[look];
                setLook(null);
                setCursor(f.key);
                setSelected({ key: f.key, name: f.name });
              }}
            />
          )}
          {editingMeta && (
            <MetadataDialog
              accountId={location.accountId}
              bucket={location.bucket}
              basePrefix={location.prefix}
              selections={editingMeta}
              onStarted={(job) => {
                upsertJob(job);
                setEditingMeta(null);
                setChecked(new Set());
                setNotice({ ok: true, text: `Added to queue: ${job.label}` });
              }}
              onCancel={() => setEditingMeta(null)}
            />
          )}
          {deleting && (
            <DeleteConfirm
              plan={deleting.plan}
              names={deleting.names}
              where={target}
              busy={deleteBusy}
              onDelete={() => confirmDelete(true)}
              onCancel={() => confirmDelete(false)}
            />
          )}
          {confirm && (
            <ConflictConfirm
              plan={confirm.plan}
              verb={confirm.verb}
              target={confirm.target}
              busy={confirmBusy}
              onReplace={() => decide("replace")}
              onSkip={() => decide("skip")}
              onCancel={() => decide("cancel")}
            />
          )}

          {/* Column header */}
          <div className="flex h-8 shrink-0 items-center border-b border-line pl-3 text-xs text-fg-3">
            <span className="flex w-8 shrink-0 justify-center">
              <input
                type="checkbox"
                checked={allChecked}
                onChange={toggleAll}
                disabled={rows.length === 0}
                aria-label="Select all shown"
              />
            </span>
            <div className={cx(COLS, "min-w-0 flex-1 pr-4 pl-1")}>
              <SortHeader label="Name" column="name" sort={sort} onSort={toggleSort} />
              <SortHeader label="Size" column="size" sort={sort} onSort={toggleSort} className="text-right" />
              <SortHeader label="Modified" column="modified" sort={sort} onSort={toggleSort} className="hidden pl-6 @lg:block" />
            </div>
          </div>

          {/* Search: offered while filtering, then a bar with what was searched */}
          {filter.trim() && state.status === "ok" && (
            <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-1.5 text-xs text-fg-3 tabular-nums">
              {search ? (
                <>
                  <span className="min-w-0 truncate">
                    {count(search.result.matchCount, "match", "matches")} ·{" "}
                    {count(search.result.scanned, "file")} searched
                    {!search.result.complete && ", more not listed yet"}
                    {search.result.listCalls > 0 && ` (${count(search.result.listCalls, "list request")})`}
                    {search.result.matchCount > search.result.matches.length &&
                      ` · first ${search.result.matches.length.toLocaleString("en-US")} shown`}
                  </span>
                  <span className="ml-auto flex shrink-0 gap-1">
                    {!search.result.complete && (
                      <Button size="sm" loading={searching} onClick={() => runSearch(search.query, { more: true })}>
                        Search further
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={searching}
                      title={`Listed ${formatDate(search.result.indexedAt)}`}
                      onClick={() => runSearch(search.query, { refresh: true })}
                    >
                      Refresh
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setSearch(null)}>
                      Back to folder
                    </Button>
                  </span>
                </>
              ) : (
                <>
                  <span className="min-w-0 truncate">Filtering this folder only. Press Enter to search subfolders too</span>
                  <Button
                    size="sm"
                    className="ml-auto"
                    loading={searching}
                    title="Lists every file below this folder once: 1 Class A request per 1,000 files. Later searches here are free"
                    onClick={() => runSearch(filter)}
                  >
                    Search subfolders
                  </Button>
                </>
              )}
              {searchError && <span className="w-full text-danger-ink">{searchError}</span>}
            </div>
          )}

          {/* Body */}
          {state.status === "loading" ? (
            <div className="flex flex-1 items-center justify-center">
              <Spinner label="Loading folder" />
            </div>
          ) : state.status === "error" ? (
            <div className="p-4">
              <Notice tone="error">{state.error}</Notice>
            </div>
          ) : rows.length === 0 ? (
            <div
              className="flex flex-1 items-center justify-center text-sm text-fg-3"
              onContextMenu={(e) => openMenu(e, null)}
            >
              {search
                ? "Nothing found below this folder"
                : filter || isActive(dates)
                  ? "Nothing matches the filter in this folder"
                  : "Empty folder. Drop files here or use Upload"}
            </div>
          ) : (
            <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto" onContextMenu={(e) => openMenu(e, null)}>
              <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
                {virtualizer.getVirtualItems().map((v) => {
                  const row = rows[v.index];
                  const id = rowId(row);
                  const isChecked = checked.has(id);
                  const isOpen = row.type === "object" && selected?.key === row.key;
                  const isCursor = cursor === id;
                  return (
                    <div
                      key={v.key}
                      className={cx(
                        "absolute inset-x-0 top-0 flex items-center pl-3 transition-colors duration-150 ease-out",
                        isChecked || isOpen ? "bg-brand-soft" : isCursor ? "bg-raised" : "hover:bg-raised",
                      )}
                      style={{ height: v.size, transform: `translateY(${v.start}px)` }}
                      onContextMenu={(e) => openMenu(e, row)}
                    >
                      <span className="flex w-8 shrink-0 justify-center">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleCheck(id)}
                          aria-label={`Select ${row.name}`}
                        />
                      </span>
                      <button
                        title={row.type === "object" ? row.key : row.prefix}
                        onClick={() => {
                          setCursor(id);
                          if (row.type === "folder") goPrefix(row.prefix);
                          else setSelected({ key: row.key, name: row.name });
                        }}
                        onDoubleClick={() => row.type === "object" && openLook(row.key)}
                        className={cx(COLS, "h-full min-w-0 flex-1 items-center pr-4 pl-1 text-left text-sm")}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          {row.type === "folder" ? (
                            <Folder size={16} className="shrink-0 fill-sunken text-fg-2" />
                          ) : (
                            <File size={16} className="shrink-0 text-fg-3" />
                          )}
                          <span className="truncate">{row.name}</span>
                        </span>
                        <span className="text-right text-fg-2 tabular-nums">
                          {row.type === "object" ? formatBytes(row.size) : <span className="text-fg-3">—</span>}
                        </span>
                        <span className="hidden truncate pl-6 text-fg-3 tabular-nums @lg:block">
                          {row.type === "object" ? formatDate(row.lastModified) : "—"}
                        </span>
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Footer */}
          {state.status === "ok" && (
            <div className="flex h-10 shrink-0 items-center gap-3 border-t border-line px-4 text-xs text-fg-3 tabular-nums">
              <span className="min-w-0 truncate">
                {search
                  ? count(search.result.matchCount, "match", "matches")
                  : `${count(state.data.folders.length, "folder")} · ${count(state.data.objects.length, "file")}`}
                {isActive(dates)
                  ? ` · ${describe(dates)}: ${count(rows.filter((r) => r.type === "object").length, "file")}`
                  : filter && !search && ` · ${count(rows.length, "match", "matches")}`}
                {checked.size > 0 && ` · ${checked.size.toLocaleString("en-US")} selected`}
                {state.data.nextToken && !search && " · more available"}
              </span>
              {moreError && <span className="truncate text-danger-ink">{moreError}</span>}
              {state.data.nextToken && !search && (
                <Button size="sm" className="ml-auto" onClick={loadMore} loading={loadingMore}>
                  Load more
                </Button>
              )}
            </div>
          )}
          {/* Below 1280px the panel floats over the list instead of squeezing it. */}
          {detail && !wide && (
            <div className="absolute inset-y-0 right-0 z-30 flex shadow-[0_8px_24px_rgba(0,0,0,0.12)]">{detail}</div>
          )}
        </div>
      </div>
      {detail && wide && detail}
    </div>
  );
}

interface MenuAction {
  icon: React.ReactNode;
  title: string;
  description: string;
  onClick: () => void;
}

function ActionMenu({
  label,
  icon,
  badge = 0,
  compact = false,
  busy,
  items,
}: {
  label: string;
  icon: React.ReactNode;
  /** Shown next to the icon when the label is hidden (narrow toolbar). */
  badge?: number;
  /** Keep the label hidden until the list is wide, so the path has room. */
  compact?: boolean;
  busy: boolean;
  items: MenuAction[];
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <div className="relative shrink-0">
      <Button
        onClick={() => setOpen((o) => !o)}
        loading={busy}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        icon={icon}
        className={compact ? "px-2 @4xl:px-3" : "px-2 @2xl:px-3"}
      >
        {/* Narrow: icon (+ count). Wide: full label. */}
        <span className={compact ? "hidden @4xl:inline" : "hidden @2xl:inline"}>{label}</span>
        {badge > 0 && (
          <span className={cx("font-mono text-xs tabular-nums", compact ? "@4xl:hidden" : "@2xl:hidden")}>{badge}</span>
        )}
        <ChevronDown size={14} className="text-fg-3" />
      </Button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div
            role="menu"
            className="animate-enter absolute right-0 z-50 mt-1 w-64 overflow-hidden rounded-xl bg-surface p-1 shadow-[0_8px_24px_rgba(0,0,0,0.08)] ring-1 ring-line"
          >
            {items.map((it) => (
              <MenuItem
                key={it.title}
                icon={it.icon}
                title={it.title}
                onClick={() => {
                  setOpen(false);
                  it.onClick();
                }}
              >
                {it.description}
              </MenuItem>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function MenuItem({
  icon,
  title,
  children,
  onClick,
}: {
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      role="menuitem"
      onClick={onClick}
      className="flex w-full gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors duration-150 ease-out hover:bg-raised"
    >
      <span className="mt-0.5 shrink-0 text-fg-3">{icon}</span>
      <span>
        <span className="block text-sm font-medium">{title}</span>
        <span className="block text-xs text-fg-3">{children}</span>
      </span>
    </button>
  );
}
