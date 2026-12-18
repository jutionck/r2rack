import { createPortal } from "react-dom";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { ChevronRight, Database, Folder, Loader2, X } from "lucide-react";
import { AccountDot, Button, DialogActions, IconButton, Notice, Spinner, cx, inputClass } from "./ui";
import { api, errorMessage, type Account, type BucketList } from "../lib/api";
import { bucketCache, listingCache, listingKey, type Listing, type Location } from "../lib/browseCache";
import { count } from "../lib/format";

type Load<T> = { status: "loading" } | { status: "error"; error: string } | { status: "ok"; data: T };

/** Choose where a copy or move goes: account → bucket → folder, plus an optional new folder. */
export default function DestinationPicker({
  mode,
  itemCount,
  source,
  accounts,
  busy,
  onPick,
  onCancel,
  title,
  streamNote = true,
  fromServer,
}: {
  mode: "copy" | "move";
  /** Replaces "Copy 3 items to" (the migration wizard). */
  title?: string;
  /** Say when data streams through this computer; off when the source is local anyway. */
  streamNote?: boolean;
  itemCount: number;
  /** Where the items are now; the picker starts there. Absent: start at the first account. */
  source?: Location;
  /** The items come from one of your servers (named here): they pass through this computer. */
  fromServer?: string;
  accounts: Account[];
  busy: boolean;
  onPick: (dest: Location) => void;
  onCancel: () => void;
}) {
  const start = source ?? { accountId: accounts[0]?.id ?? "", bucket: "", prefix: "" };
  const [at, setAt] = useState<Location>(start);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set([start.accountId]));
  const [buckets, setBuckets] = useState<Record<string, Load<BucketList>>>(() => {
    const init: Record<string, Load<BucketList>> = {};
    for (const [id, data] of bucketCache) init[id] = { status: "ok", data };
    return init;
  });
  const [listing, setListing] = useState<Load<Listing>>({ status: "loading" });
  const [loadingMore, setLoadingMore] = useState(false);
  const [newFolder, setNewFolder] = useState("");

  const loadBuckets = useCallback(async (id: string) => {
    if (bucketCache.has(id)) return;
    setBuckets((b) => ({ ...b, [id]: { status: "loading" } }));
    try {
      const data = await api.listBuckets(id);
      bucketCache.set(id, data);
      setBuckets((b) => ({ ...b, [id]: { status: "ok", data } }));
    } catch (e) {
      setBuckets((b) => ({ ...b, [id]: { status: "error", error: errorMessage(e) } }));
    }
  }, []);

  useEffect(() => {
    if (start.accountId) loadBuckets(start.accountId);
  }, [start.accountId, loadBuckets]);

  // Folders of the current location; cached like the Browser (each list is a Class A operation).
  const key = listingKey(at);
  useEffect(() => {
    if (!at.bucket) return;
    const cached = listingCache.get(key);
    if (cached) {
      setListing({ status: "ok", data: cached });
      return;
    }
    let live = true;
    setListing({ status: "loading" });
    api
      .listObjects(at.accountId, at.bucket, at.prefix)
      .then((page) => {
        listingCache.set(key, page);
        if (live) setListing({ status: "ok", data: page });
      })
      .catch((e) => live && setListing({ status: "error", error: errorMessage(e) }));
    return () => {
      live = false;
    };
  }, [key, at]);

  async function loadMore() {
    if (listing.status !== "ok" || !listing.data.nextToken) return;
    setLoadingMore(true);
    try {
      const page = await api.listObjects(at.accountId, at.bucket, at.prefix, listing.data.nextToken);
      const merged: Listing = {
        folders: [...listing.data.folders, ...page.folders],
        objects: [...listing.data.objects, ...page.objects],
        nextToken: page.nextToken,
      };
      listingCache.set(key, merged);
      setListing({ status: "ok", data: merged });
    } catch (e) {
      setListing({ status: "error", error: errorMessage(e) });
    } finally {
      setLoadingMore(false);
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onCancel]);

  function toggle(id: string) {
    setExpanded((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else {
        n.add(id);
        loadBuckets(id);
      }
      return n;
    });
  }

  const segments = at.prefix.split("/").filter(Boolean);
  const prefixAt = (i: number) =>
    segments
      .slice(0, i + 1)
      .map((s) => `${s}/`)
      .join("");
  const folderName = newFolder.trim();
  const nameError = folderName.includes("/") ? "Use a name without /" : null;
  const finalPrefix = folderName && !nameError ? `${at.prefix}${folderName}/` : at.prefix;
  const account = accounts.find((a) => a.id === at.accountId);
  const otherAccount = streamNote && !fromServer && at.accountId !== start.accountId;
  const verb = mode === "copy" ? "Copy" : "Move";

  return createPortal(
    <div
      className="animate-fade fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6"
      onMouseDown={(e) => e.target === e.currentTarget && !busy && onCancel()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="dest-title"
        className="animate-enter flex h-[min(560px,100%)] w-full max-w-3xl flex-col rounded-2xl bg-surface shadow-[0_8px_24px_rgba(0,0,0,0.12)] ring-1 ring-line"
      >
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-line pr-3 pl-6">
          <div className="min-w-0">
            <h2 id="dest-title" className="text-base font-medium">
              {title ?? `${verb} ${count(itemCount, "item")} to`}
            </h2>
          </div>
          <IconButton label="Close" onClick={onCancel} disabled={busy}>
            <X size={16} />
          </IconButton>
        </div>

        <div className="flex min-h-0 flex-1">
          {/* Accounts and buckets */}
          <nav aria-label="Accounts" className="w-56 shrink-0 space-y-0.5 overflow-auto border-r border-line p-2">
            {accounts.map((a) => {
              const open = expanded.has(a.id);
              const state = buckets[a.id];
              return (
                <div key={a.id}>
                  <button
                    onClick={() => toggle(a.id)}
                    aria-expanded={open}
                    className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm font-medium hover:bg-raised"
                  >
                    <ChevronRight
                      size={14}
                      className={cx("shrink-0 text-fg-3 transition-transform duration-150 ease-out", open && "rotate-90")}
                    />
                    <AccountDot color={a.color} />
                    <span className="truncate">{a.name}</span>
                  </button>
                  {open && (
                    <div className="space-y-0.5">
                      {state?.status === "loading" && (
                        <div className="flex h-8 items-center gap-2 pl-9 text-xs text-fg-3">
                          <Loader2 size={14} className="animate-spin" /> Loading buckets
                        </div>
                      )}
                      {state?.status === "error" && <p className="py-1 pr-2 pl-9 text-xs text-danger-ink">{state.error}</p>}
                      {state?.status === "ok" &&
                        state.data.buckets.map((b) => {
                          const active = at.accountId === a.id && at.bucket === b.name;
                          return (
                            <button
                              key={b.name}
                              onClick={() => setAt({ accountId: a.id, bucket: b.name, prefix: "" })}
                              className={cx(
                                "flex h-8 w-full items-center gap-2 rounded-md pr-2 pl-9 text-left text-sm",
                                active ? "bg-raised font-medium text-fg" : "text-fg-2 hover:bg-raised hover:text-fg",
                              )}
                            >
                              <Database size={14} className="shrink-0 text-fg-3" />
                              <span className="truncate">{b.name}</span>
                            </button>
                          );
                        })}
                    </div>
                  )}
                </div>
              );
            })}
            {accounts.length === 1 && (
              <p className="px-2 pt-3 text-xs text-fg-3">
                To copy to another Cloudflare account,{" "}
                <Link to="/accounts" onClick={onCancel} className="font-medium text-brand-ink hover:underline">
                  add it in Accounts
                </Link>{" "}
                first
              </p>
            )}
          </nav>

          {/* Folders in the chosen bucket */}
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex h-10 shrink-0 items-center gap-0.5 overflow-hidden border-b border-line px-3 text-sm">
              {[{ label: at.bucket, prefix: "" }, ...segments.map((s, i) => ({ label: s, prefix: prefixAt(i) }))].map(
                (c, i, all) => (
                  <span key={i} className="flex min-w-0 items-center gap-0.5">
                    {i > 0 && <ChevronRight size={14} className="shrink-0 text-fg-3/60" />}
                    <button
                      onClick={() => setAt({ ...at, prefix: c.prefix })}
                      disabled={i === all.length - 1}
                      className={cx(
                        "truncate rounded-md px-1 py-0.5",
                        i === all.length - 1 ? "font-medium text-fg" : "text-fg-2 hover:bg-raised hover:text-fg",
                      )}
                    >
                      {c.label}
                    </button>
                  </span>
                ),
              )}
            </div>
            <div className="min-h-0 flex-1 overflow-auto p-2">
              {!at.bucket && (
                <p className="flex h-full items-center justify-center text-sm text-fg-3">Choose a bucket on the left</p>
              )}
              {at.bucket && listing.status === "loading" && (
                <div className="flex h-full items-center justify-center">
                  <Spinner label="Loading folder" />
                </div>
              )}
              {at.bucket && listing.status === "error" && <Notice tone="error">{listing.error}</Notice>}
              {at.bucket &&
                listing.status === "ok" &&
                (listing.data.folders.length === 0 ? (
                  <p className="flex h-full items-center justify-center text-sm text-fg-3">No folders here</p>
                ) : (
                  <ul className="space-y-0.5">
                    {listing.data.folders.map((f) => (
                      <li key={f.prefix}>
                        <button
                          onClick={() => setAt({ ...at, prefix: f.prefix })}
                          className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-raised"
                        >
                          <Folder size={16} className="shrink-0 fill-sunken text-fg-2" />
                          <span className="truncate">{f.name}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ))}
              {listing.status === "ok" && listing.data.nextToken && (
                <Button size="sm" className="mt-2" onClick={loadMore} loading={loadingMore}>
                  Load more
                </Button>
              )}
            </div>
            <div className="shrink-0 border-t border-line p-3">
              <label className="flex items-center gap-2 text-sm">
                <span className="shrink-0 text-fg-2">Into a new folder</span>
                <input
                  value={newFolder}
                  onChange={(e) => setNewFolder(e.target.value)}
                  placeholder="Optional"
                  className={cx(inputClass, "min-w-0 flex-1")}
                />
              </label>
              {nameError && <p className="mt-1 text-xs text-danger-ink">{nameError}</p>}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-3 border-t border-line px-6 py-4">
          <div className="min-w-0 flex-1 text-xs text-fg-3">
            <p className="flex min-w-0 items-center gap-1.5 text-sm text-fg">
              {account && <AccountDot color={account.color} />}
              <span className="shrink-0 text-fg-2">{account?.name}</span>
              <span className="truncate font-mono" title={`${at.bucket}/${finalPrefix}`}>
                {at.bucket}/{finalPrefix}
              </span>
            </p>
            {fromServer ? (
              <p className="mt-1">
                Files pass through this computer, so the speed depends on both connections
                {mode === "move" && `. Each file is deleted from ${fromServer} after its upload succeeds`}
              </p>
            ) : (
              (otherAccount || mode === "move") && (
                <p className="mt-1">
                  {otherAccount && "Between accounts the data streams through this computer"}
                  {otherAccount && mode === "move" && ". "}
                  {mode === "move" && "R2 originals stay in place for you to review and delete"}
                </p>
              )
            )}
          </div>
          <DialogActions>
            <Button variant="ghost" onClick={onCancel} disabled={busy}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={!!nameError || !at.bucket}
              onClick={() => onPick({ ...at, prefix: finalPrefix })}
            >
              {verb} here
            </Button>
          </DialogActions>
        </div>
      </div>
    </div>,
    document.body,
  );
}
