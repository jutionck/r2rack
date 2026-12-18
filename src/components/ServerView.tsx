import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Menu, MenuItem as NativeItem, PredefinedMenuItem } from "@tauri-apps/api/menu";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import {
  ArrowRightLeft,
  ArrowUp,
  CloudUpload,
  Check,
  ChevronRight,
  Copy,
  Download,
  File,
  Folder,
  FolderOpen,
  Link2,
  Maximize2,
  MoreHorizontal,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import Preview, { kindOf } from "./Preview";
import QuickLook from "./QuickLook";
import SortHeader from "./SortHeader";
import DateFilter from "./DateFilter";
import ActionMenu from "./ActionMenu";
import DestinationPicker from "./DestinationPicker";
import ConflictConfirm from "./ConflictConfirm";
import ServerMoveConfirm from "./ServerMoveConfirm";
import { describe, inRange, isActive, type DateRange } from "../lib/dateFilter";
import { sortRows, useSort } from "../lib/sort";
import { AccountDot, Button, IconButton, Notice, ProgressBar, Spinner, cx } from "./ui";
import {
  api,
  errorMessage,
  type Account,
  type PlanSummary,
  type Server,
  type ServerDir,
  type ServerEntry,
  type ServerFileInfo,
} from "../lib/api";
import type { Location } from "../lib/browseCache";
import { downloadServerBulk, downloadServerFile } from "../lib/download";
import { count, formatBytes, formatDate } from "../lib/format";
import { cancelJob, onWriteFinished, upsertJob, useJob } from "../lib/transfers";

const ROW_HEIGHT = 32;
const COLS = "grid grid-cols-[minmax(0,1fr)_80px] @lg:grid-cols-[minmax(0,1fr)_88px_184px]";

type Row = ServerEntry & { folder: boolean };
type Load = { status: "loading" } | { status: "ok"; data: ServerDir } | { status: "error"; error: string };

const parentOf = (p: string) => {
  if (p === "/" || !p.includes("/")) return null;
  const i = p.replace(/\/+$/, "").lastIndexOf("/");
  return i <= 0 ? "/" : p.slice(0, i);
};
const nameOf = (p: string) => p.replace(/\/+$/, "").split("/").pop() || "/";
const asDir = (p: string) => (p.endsWith("/") ? p : `${p}/`);

/** The folder the keyboard returns to after going up a level. */
let cameFrom: string | null = null;

/**
 * Files on one of your servers over SFTP: browse, preview, download, and copy or
 * move into R2. Listing a server folder costs nothing, so Refresh is always safe.
 */
export default function ServerView({
  server,
  accounts,
  path,
  onNavigate,
}: {
  server: Server;
  /** R2 accounts, for Copy to R2 and Move to R2. */
  accounts: Account[];
  /** Absolute folder path; "" opens the start folder. */
  path: string;
  onNavigate: (path: string) => void;
}) {
  const [state, setState] = useState<Load>({ status: "loading" });
  const [filter, setFilter] = useState("");
  const [dates, setDates] = useState<DateRange | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<ServerEntry | null>(null);
  const [look, setLook] = useState<number | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(() => {
    const from = cameFrom;
    cameFrom = null;
    return from;
  });

  /** A path we just listed under another name (the start folder resolving). */
  const resolved = useRef<string | null>(null);
  const load = useCallback(async () => {
    setState({ status: "loading" });
    try {
      const data = await api.listServerDir(server.id, path);
      setState({ status: "ok", data });
      // The start folder resolves to a real path: remember it, so Up and the breadcrumb work.
      if (data.path !== path) {
        resolved.current = data.path;
        onNavigate(data.path);
      }
    } catch (e) {
      setState({ status: "error", error: errorMessage(e) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server.id, path]);

  useEffect(() => {
    if (resolved.current === path) {
      resolved.current = null;
      return;
    }
    load();
  }, [load, path]);

  const dir = state.status === "ok" ? state.data.path : path;
  const { sort, toggle: toggleSort } = useSort();
  const rows: Row[] = useMemo(() => {
    if (state.status !== "ok") return [];
    const q = filter.trim().toLowerCase();
    const match = (r: ServerEntry) => !q || r.name.toLowerCase().includes(q);
    return sortRows(
      state.data.folders.filter(match).map((f): Row => ({ ...f, folder: true })),
      state.data.files.filter((f) => match(f) && inRange(f.modified, dates)).map((f): Row => ({ ...f, folder: false })),
      sort,
    );
  }, [state, filter, sort, dates]);
  const allChecked = rows.length > 0 && rows.every((r) => checked.has(r.path));
  const files = useMemo(() => rows.filter((r) => !r.folder), [rows]);
  const parent = dir ? parentOf(dir) : null;

  const go = (p: string) => {
    setChecked(new Set());
    setSelected(null);
    setFilter("");
    setCursor(null);
    onNavigate(p);
  };

  const openLook = (p: string) => {
    const i = files.findIndex((f) => f.path === p);
    if (i >= 0) setLook(i);
  };

  function toggleCheck(p: string) {
    const next = new Set(checked);
    if (next.has(p)) next.delete(p);
    else next.add(p);
    setChecked(next);
  }

  async function run(start: () => Promise<{ label: string } | null>) {
    setNote(null);
    try {
      const job = await start();
      if (job) setNote(`Downloading ${job.label}. Progress in Transfers`);
    } catch (e) {
      setNote(errorMessage(e));
    }
  }

  /** The checked items, or the whole folder when nothing is checked. */
  function downloadItems(items?: Row[]) {
    const picked = items ?? rows.filter((r) => checked.has(r.path));
    if (picked.length === 0) {
      // The folder itself, under its own name.
      const p = parentOf(dir);
      const root = !p;
      return run(() =>
        downloadServerBulk({
          serverId: server.id,
          base: root ? "/" : asDir(p),
          selections: [asDir(dir)],
          wrap: root ? server.name : null,
          label: root ? server.name : nameOf(dir),
        }),
      );
    }
    if (picked.length === 1 && !picked[0].folder) {
      return run(() => downloadServerFile(server.id, picked[0].path, picked[0].name));
    }
    const single = picked.length === 1 ? picked[0] : null;
    return run(() =>
      downloadServerBulk({
        serverId: server.id,
        base: asDir(dir),
        selections: picked.map((r) => (r.folder ? asDir(r.path) : r.path)),
        wrap: single ? null : nameOf(dir) === "/" ? server.name : nameOf(dir),
        label: single ? single.name : `${count(picked.length, "item")} from ${nameOf(dir) === "/" ? server.name : nameOf(dir)}`,
      }),
    );
  }

  // --- Copy or move into R2 ------------------------------------------------
  /** Items being sent to R2 (absolute paths, folders end with "/"), waiting for a destination. */
  const [sending, setSending] = useState<{ mode: "copy" | "move"; items: Row[] } | null>(null);
  const [planning, setPlanning] = useState(false);
  const [pending, setPending] = useState<{ plan: PlanSummary; mode: "copy" | "move"; target: string } | null>(null);
  const [startingPlan, setStartingPlan] = useState(false);

  /** The checked items, or the whole folder when nothing is checked. */
  function sendItems(mode: "copy" | "move", items?: Row[]) {
    if (accounts.length === 0) {
      setNote("Add an R2 account in Accounts first");
      return;
    }
    const picked = items ?? rows.filter((r) => checked.has(r.path));
    if (picked.length === 0) {
      if (!parentOf(dir)) {
        setNote(mode === "move" ? "The root folder can't be moved. Open a folder or check items" : "Check items to copy from the root folder");
        return;
      }
      setSending({ mode, items: [{ name: nameOf(dir), path: dir, size: 0, modified: null, link: false, folder: true }] });
    } else {
      setSending({ mode, items: picked });
    }
  }

  async function planSend(dest: Location) {
    if (!sending) return;
    const { mode, items } = sending;
    const base = items.length === 1 && items[0].path === dir ? asDir(parentOf(dir) ?? "/") : asDir(dir);
    setPlanning(true);
    setNote(null);
    try {
      const plan = await api.planServerUpload({
        mode,
        serverId: server.id,
        base,
        selections: items.map((r) => (r.folder ? asDir(r.path) : r.path)),
        accountId: dest.accountId,
        bucket: dest.bucket,
        prefix: dest.prefix,
        label: items.length === 1 ? items[0].name : `${count(items.length, "item")} from ${nameOf(dir) === "/" ? server.name : nameOf(dir)}`,
      });
      setSending(null);
      const target = `${dest.bucket}/${dest.prefix}`;
      if (plan.files === 0) {
        api.discardPlan(plan.id).catch(() => {});
        setNote(plan.rejected[0] ?? "Nothing to copy, the selected folders are empty");
      } else if (mode === "move" || plan.existingCount > 0) {
        setPending({ plan, mode, target });
      } else {
        await startSend(plan, false);
      }
    } catch (e) {
      setSending(null);
      setNote(errorMessage(e));
    } finally {
      setPlanning(false);
    }
  }

  // A finished move changed this server's folders: list again (server listings are free).
  useEffect(
    () => onWriteFinished((job) => job.mode === "move" && job.accountId === `server:${server.id}` && load()),
    [server.id, load],
  );

  async function startSend(plan: PlanSummary, replace: boolean) {
    const job = await api.startPlan(plan.id, replace);
    upsertJob(job);
    setChecked(new Set());
    const rejected = plan.rejectedCount > 0 ? `. ${count(plan.rejectedCount, "file")} can't be copied` : "";
    setNote(`${job.mode === "move" ? "Moving" : "Copying"} ${job.label} to R2. Progress in Transfers${rejected}`);
  }

  async function decide(choice: "replace" | "skip" | "cancel") {
    if (!pending) return;
    if (choice === "cancel") {
      api.discardPlan(pending.plan.id).catch(() => {});
      setPending(null);
      return;
    }
    setStartingPlan(true);
    try {
      await startSend(pending.plan, choice === "replace");
    } catch (e) {
      setNote(errorMessage(e));
    } finally {
      setStartingPlan(false);
      setPending(null);
    }
  }

  async function openMenu(e: React.MouseEvent, row: Row | null) {
    e.preventDefault();
    e.stopPropagation();
    const items = row
      ? row.folder
        ? [
            await NativeItem.new({ text: "Open", action: () => go(row.path) }),
            await NativeItem.new({ text: "Download…", action: () => downloadItems([row]) }),
            await NativeItem.new({ text: "Copy to R2…", action: () => sendItems("copy", [row]) }),
            await NativeItem.new({ text: "Move to R2…", action: () => sendItems("move", [row]) }),
            await PredefinedMenuItem.new({ item: "Separator" }),
            await NativeItem.new({ text: "Copy path", action: () => writeText(row.path) }),
          ]
        : [
            await NativeItem.new({ text: "Open large", action: () => openLook(row.path) }),
            await NativeItem.new({ text: "Download…", action: () => downloadItems([row]) }),
            await NativeItem.new({ text: "Copy to R2…", action: () => sendItems("copy", [row]) }),
            await NativeItem.new({ text: "Move to R2…", action: () => sendItems("move", [row]) }),
            await PredefinedMenuItem.new({ item: "Separator" }),
            await NativeItem.new({ text: "Copy path", action: () => writeText(row.path) }),
          ]
      : [
          await NativeItem.new({ text: "Download this folder…", action: () => downloadItems([]) }),
          await NativeItem.new({ text: "Copy this folder to R2…", action: () => sendItems("copy", []) }),
          await NativeItem.new({ text: "Refresh", action: () => load() }),
          await PredefinedMenuItem.new({ item: "Separator" }),
          await NativeItem.new({ text: "Copy path", action: () => writeText(dir) }),
        ];
    if (row && checked.size > 1 && checked.has(row.path)) {
      const n = count(checked.size, "item");
      items.splice(
        1,
        3,
        await NativeItem.new({ text: `Download ${n}…`, action: () => downloadItems() }),
        await NativeItem.new({ text: `Copy ${n} to R2…`, action: () => sendItems("copy") }),
        await NativeItem.new({ text: `Move ${n} to R2…`, action: () => sendItems("move") }),
      );
    }
    const menu = await Menu.new({ items });
    await menu.popup();
  }

  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
  });

  const cursorShown = useRef(false);
  useEffect(() => {
    if (cursorShown.current || !cursor || !rows.length) return;
    cursorShown.current = true;
    const i = rows.findIndex((r) => r.path === cursor);
    if (i >= 0) virtualizer.scrollToIndex(i, { align: "auto" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);

  const moveTo = (i: number) => {
    const row = rows[i];
    if (!row) return;
    setCursor(row.path);
    setSelected(row.folder ? null : row);
    virtualizer.scrollToIndex(i, { align: "auto" });
  };

  // Same keys as the R2 list: arrows, Home/End, Enter, Space, Backspace or Cmd+Up.
  useEffect(() => {
    if (look !== null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey) return;
      const el = document.activeElement;
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return;
      if (el instanceof HTMLElement && el.isContentEditable) return;
      if (document.querySelector("[role=dialog]")) return;
      const mod = e.metaKey || e.ctrlKey;
      const current = rows.findIndex((r) => r.path === (cursor ?? selected?.path));
      if ((e.key === "Backspace" && !mod) || (e.key === "ArrowUp" && mod)) {
        if (!parent) return;
        cameFrom = dir;
        go(parent);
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
        if (row.folder) go(row.path);
        else openLook(row.path);
      } else if (e.key === " " && selected) {
        openLook(selected.path);
      } else if (e.key === "Escape" && selected) {
        setSelected(null);
      } else {
        return;
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Breadcrumb from the root, shortened to root › … › last two when deep.
  const parts = dir.split("/").filter(Boolean);
  const crumbs: { label: string; path: string | null }[] = [
    { label: "/", path: "/" },
    ...parts.map((s, i) => ({ label: s, path: `/${parts.slice(0, i + 1).join("/")}` })),
  ];
  const shown = crumbs.length > 4 ? [crumbs[0], { label: "…", path: null }, ...crumbs.slice(-2)] : crumbs;

  const detail = selected && (
    <ServerFileDetail
      key={selected.path}
      server={server}
      entry={selected}
      onOpenLarge={() => openLook(selected.path)}
      onCopyToR2={() => sendItems("copy", [{ ...selected, folder: false }])}
      onClose={() => setSelected(null)}
    />
  );

  return (
    <div className="relative flex min-w-0 flex-1">
      <div className="@container flex min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 flex-wrap items-center gap-x-1 gap-y-2 border-b border-line px-3 py-2">
          <div className="flex min-w-0 flex-1 basis-full items-center @2xl:basis-0">
            <IconButton label="Up one folder" onClick={() => parent && go(parent)} disabled={!parent}>
              <ArrowUp size={16} />
            </IconButton>
            <nav aria-label="Location" className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden px-1 text-sm">
              <span className="hidden shrink-0 items-center gap-1.5 text-fg-3 @3xl:flex">
                <AccountDot color={server.color} />
                <span className="max-w-32 truncate">{server.name}</span>
                <ChevronRight size={14} className="text-fg-3/60" />
              </span>
              {shown.map((c, i) => {
                const last = i === shown.length - 1;
                return (
                  <span key={i} className={cx("flex min-w-0 items-center gap-0.5", last ? "max-w-[60%] shrink-0" : "shrink")}>
                    {i > 1 && <ChevronRight size={14} className="shrink-0 text-fg-3/60" />}
                    {c.path === null ? (
                      <span className="px-1 text-fg-3" title={dir}>
                        …
                      </span>
                    ) : (
                      <button
                        onClick={() => go(c.path!)}
                        disabled={last}
                        title={c.path}
                        className={cx(
                          "truncate rounded-md px-1 py-0.5 transition-colors duration-150 ease-out",
                          c.label === "/" && "font-mono",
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
                onKeyDown={(e) => e.key === "Escape" && setFilter("")}
                placeholder="Filter"
                className="h-control w-full rounded-md border border-line-strong bg-surface pr-2 pl-8 text-sm outline-none select-text placeholder:text-fg-3 focus:border-brand-ink focus:ring-3 focus:ring-brand/20 @2xl:w-24 @4xl:w-36 @5xl:w-44"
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
                    icon: <CloudUpload size={16} />,
                    title: "Copy to R2…",
                    description: "Into a bucket, through this computer",
                    onClick: () => sendItems("copy"),
                  },
                  {
                    icon: <ArrowRightLeft size={16} />,
                    title: "Move to R2…",
                    description: "Copies, then deletes each file from the server",
                    onClick: () => sendItems("move"),
                  },
                ]}
              />
            )}
            <Button size="sm" icon={<Download size={16} />} onClick={() => downloadItems()} disabled={state.status !== "ok"}>
              {checked.size > 0 ? `Download ${count(checked.size, "item")}` : "Download folder"}
            </Button>
            <IconButton label="Refresh" onClick={load} disabled={state.status === "loading"}>
              <RefreshCw size={16} />
            </IconButton>
          </div>
        </div>

        <div className="flex h-8 shrink-0 items-center border-b border-line pl-3 text-xs text-fg-3">
          <span className="flex w-8 shrink-0 justify-center">
            <input
              type="checkbox"
              checked={allChecked}
              onChange={() => setChecked(allChecked ? new Set() : new Set(rows.map((r) => r.path)))}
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

        <div className="relative flex min-h-0 flex-1 flex-col">
          {note && (
            <Notice className="m-3 mb-0" onClose={() => setNote(null)}>
              {note}
            </Notice>
          )}
          {state.status === "loading" ? (
            <div className="flex flex-1 items-center justify-center">
              <Spinner label={path ? "Loading folder" : `Connecting to ${server.name}`} />
            </div>
          ) : state.status === "error" ? (
            <div className="space-y-3 p-4">
              <Notice tone="error">{state.error}</Notice>
              <Button size="sm" onClick={load}>
                Try again
              </Button>
            </div>
          ) : rows.length === 0 ? (
            <div className="flex flex-1 items-center justify-center text-sm text-fg-3" onContextMenu={(e) => openMenu(e, null)}>
              {filter || isActive(dates) ? "Nothing matches the filter in this folder" : "Empty folder"}
            </div>
          ) : (
            <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto" onContextMenu={(e) => openMenu(e, null)}>
              <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
                {virtualizer.getVirtualItems().map((v) => {
                  const row = rows[v.index];
                  const isChecked = checked.has(row.path);
                  const isOpen = !row.folder && selected?.path === row.path;
                  return (
                    <div
                      key={v.key}
                      className={cx(
                        "absolute inset-x-0 top-0 flex items-center pl-3 transition-colors duration-150 ease-out",
                        isChecked || isOpen ? "bg-brand-soft" : cursor === row.path ? "bg-raised" : "hover:bg-raised",
                      )}
                      style={{ height: v.size, transform: `translateY(${v.start}px)` }}
                      onContextMenu={(e) => openMenu(e, row)}
                    >
                      <span className="flex w-8 shrink-0 justify-center">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleCheck(row.path)}
                          aria-label={`Select ${row.name}`}
                        />
                      </span>
                      <button
                        title={row.path}
                        onClick={() => {
                          setCursor(row.path);
                          if (row.folder) go(row.path);
                          else setSelected(row);
                        }}
                        onDoubleClick={() => !row.folder && openLook(row.path)}
                        className={cx(COLS, "h-full min-w-0 flex-1 items-center pr-4 pl-1 text-left text-sm")}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          {row.folder ? (
                            <Folder size={16} className="shrink-0 fill-sunken text-fg-2" />
                          ) : (
                            <File size={16} className="shrink-0 text-fg-3" />
                          )}
                          <span className="truncate">{row.name}</span>
                          {row.link && (
                            <span title="Symbolic link" className="shrink-0 text-fg-3">
                              <Link2 size={14} />
                            </span>
                          )}
                        </span>
                        <span className="text-right text-fg-2 tabular-nums">
                          {row.folder ? <span className="text-fg-3">—</span> : formatBytes(row.size)}
                        </span>
                        <span className="hidden truncate pl-6 text-fg-3 tabular-nums @lg:block">
                          {row.modified ? formatDate(row.modified) : "—"}
                        </span>
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {state.status === "ok" && (
            <div className="flex h-10 shrink-0 items-center gap-3 border-t border-line px-4 text-xs text-fg-3 tabular-nums">
              <span className="min-w-0 truncate">
                {count(state.data.folders.length, "folder")} · {count(state.data.files.length, "file")}
                {isActive(dates)
                  ? ` · ${describe(dates)}: ${count(files.length, "file")}`
                  : filter && ` · ${count(rows.length, "match", "matches")}`}
                {checked.size > 0 && ` · ${checked.size.toLocaleString("en-US")} selected`}
              </span>
              <span className="ml-auto truncate font-mono">
                {server.username}@{server.host}
              </span>
            </div>
          )}
          {detail && <div className="absolute inset-y-0 right-0 z-30 flex shadow-[0_8px_24px_rgba(0,0,0,0.12)] xl:hidden">{detail}</div>}
        </div>
      </div>
      {detail && <div className="hidden xl:flex">{detail}</div>}
      {sending && (
        <DestinationPicker
          mode={sending.mode}
          itemCount={sending.items.length}
          accounts={accounts}
          fromServer={server.name}
          busy={planning}
          onPick={planSend}
          onCancel={() => setSending(null)}
        />
      )}
      {pending?.mode === "move" && (
        <ServerMoveConfirm
          plan={pending.plan}
          server={server.name}
          target={pending.target}
          busy={startingPlan}
          onMove={(replace) => decide(replace ? "replace" : "skip")}
          onCancel={() => decide("cancel")}
        />
      )}
      {pending?.mode === "copy" && (
        <ConflictConfirm
          plan={pending.plan}
          verb="copy"
          target={pending.target}
          busy={startingPlan}
          onReplace={() => decide("replace")}
          onSkip={() => decide("skip")}
          onCancel={() => decide("cancel")}
        />
      )}
      {look !== null && files[look] && (
        <QuickLook
          serverId={server.id}
          accountId=""
          bucket=""
          items={files.map((f) => ({ key: f.path, name: f.name, size: f.size }))}
          index={look}
          onIndex={setLook}
          onClose={() => {
            const f = files[look];
            setLook(null);
            if (f) {
              setCursor(f.path);
              setSelected(f);
            }
          }}
        />
      )}
    </div>
  );
}

function ServerFileDetail({
  server,
  entry,
  onOpenLarge,
  onCopyToR2,
  onClose,
}: {
  server: Server;
  entry: ServerEntry;
  onOpenLarge: () => void;
  onCopyToR2: () => void;
  onClose: () => void;
}) {
  const [info, setInfo] = useState<ServerFileInfo | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [dlError, setDlError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const job = useJob(jobId);
  const active = job && !["done", "error", "canceled", "paused"].includes(job.status);

  useEffect(() => {
    api
      .serverFileInfo(server.id, entry.path)
      .then(setInfo)
      .catch((e) => setInfoError(errorMessage(e)));
  }, [server.id, entry.path]);

  async function download() {
    setDlError(null);
    setStarting(true);
    try {
      const j = await downloadServerFile(server.id, entry.path, entry.name);
      if (j) setJobId(j.id);
    } catch (e) {
      setDlError(errorMessage(e));
    } finally {
      setStarting(false);
    }
  }

  async function copyPath() {
    await writeText(entry.path);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  }

  const kind = info ? kindOf(entry.name, info.contentType) : null;

  return (
    <aside className="animate-fade flex w-80 shrink-0 flex-col border-l border-line bg-surface xl:w-96">
      <div className="flex min-h-12 shrink-0 items-center gap-2 border-b border-line py-2 pr-2 pl-4">
        <p className="line-clamp-2 min-w-0 flex-1 text-sm font-medium [overflow-wrap:anywhere] select-text" title={entry.name}>
          {entry.name}
        </p>
        <IconButton label="Close panel" onClick={onClose}>
          <X size={16} />
        </IconButton>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-auto p-4">
        <div className="group relative overflow-hidden rounded-xl bg-sunken ring-1 ring-line ring-inset">
          {infoError ? (
            <Notice tone="error" className="m-2">
              {infoError}
            </Notice>
          ) : !info || !kind ? (
            <div className="flex h-40 items-center justify-center">
              <Spinner />
            </div>
          ) : (
            <>
              <Preview kind={kind} serverId={server.id} accountId="" bucket="" objectKey={entry.path} name={entry.name} />
              {kind !== "none" && (
                <IconButton
                  size="sm"
                  label="Open large (Space)"
                  onClick={onOpenLarge}
                  className="absolute top-2 right-2 bg-surface/90 text-fg-2 opacity-0 shadow-sm ring-1 ring-line group-hover:opacity-100 focus-visible:opacity-100"
                >
                  <Maximize2 size={14} />
                </IconButton>
              )}
            </>
          )}
        </div>

        <div className="space-y-2">
          {job && active ? (
            <div className="space-y-2 rounded-xl bg-sunken p-3">
              <ProgressBar value={job.bytesTotal ? job.bytesDone / job.bytesTotal : 0} />
              <div className="flex items-center justify-between text-xs text-fg-2 tabular-nums">
                <span>
                  {formatBytes(job.bytesDone)} / {formatBytes(job.bytesTotal)}
                </span>
                <Button size="sm" variant="ghost" loading={job.canceling} onClick={() => cancelJob(job.id)}>
                  {job.canceling ? "Canceling" : "Cancel"}
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex gap-2">
              <Button variant="primary" className="flex-1" icon={<Download size={16} />} loading={starting} onClick={download}>
                Download
              </Button>
              <Button className="flex-1" icon={<CloudUpload size={16} />} onClick={onCopyToR2}>
                Copy to R2
              </Button>
            </div>
          )}
          {job?.status === "done" && (
            <Notice
              tone="ok"
              action={
                <button onClick={() => revealItemInDir(job.dest)} className="flex shrink-0 items-center gap-1 font-medium hover:underline">
                  <FolderOpen size={14} /> Show
                </button>
              }
            >
              Saved
            </Notice>
          )}
          {(dlError || job?.status === "error") && <Notice tone="error">{dlError ?? job?.error}</Notice>}
          {job?.status === "canceled" && <Notice>Download canceled</Notice>}
          {job?.status === "paused" && <Notice>Download paused. Resume it in Transfers</Notice>}
        </div>

        <dl className="space-y-3 border-t border-line pt-4 text-xs">
          <Meta label="Path">
            <span className="flex items-start gap-1.5">
              <span className="min-w-0 flex-1 font-mono [overflow-wrap:anywhere] select-text">{entry.path}</span>
              <IconButton size="sm" label={copied ? "Copied" : "Copy path"} onClick={copyPath} className="-mt-1">
                {copied ? <Check size={14} className="text-ok-ink" /> : <Copy size={14} />}
              </IconButton>
            </span>
          </Meta>
          <Meta label="Server">{server.name}</Meta>
          {info && (
            <>
              <Meta label="Size">
                <span className="tabular-nums">
                  {formatBytes(info.size)} <span className="text-fg-3">({info.size.toLocaleString("en-US")} bytes)</span>
                </span>
              </Meta>
              <Meta label="Type">
                <span className="font-mono">{info.contentType ?? "—"}</span>
              </Meta>
              <Meta label="Modified">
                <span className="tabular-nums">{info.modified ? formatDate(info.modified) : "—"}</span>
              </Meta>
              {info.permissions && (
                <Meta label="Permissions">
                  <span className="font-mono">{info.permissions}</span>
                </Meta>
              )}
              {(info.uid !== null || info.gid !== null) && (
                <Meta label="Owner">
                  <span className="font-mono tabular-nums">
                    uid {info.uid ?? "—"} · gid {info.gid ?? "—"}
                  </span>
                </Meta>
              )}
            </>
          )}
        </dl>
      </div>
    </aside>
  );
}

function Meta({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-fg-3">{label}</dt>
      <dd className="mt-0.5 text-fg">{children}</dd>
    </div>
  );
}
