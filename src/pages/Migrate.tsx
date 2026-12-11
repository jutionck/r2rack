// Migration wizard: copy a local folder, a folder on one of your servers, an R2
// bucket or a bucket on another S3-compatible service into R2, in four steps.
// It plans with the same commands as Browser upload/copy and runs as one saved
// transfer job, so it pauses, resumes after a restart and retries like any other.
import { useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Link } from "react-router";
import { ArrowUp, Cloud, Database, Folder, HardDrive, Server as ServerIcon } from "lucide-react";
import PageHeader from "../components/PageHeader";
import DestinationPicker from "../components/DestinationPicker";
import {
  AccountDot,
  Button,
  EmptyState,
  Field,
  IconButton,
  Notice,
  ProgressBar,
  Select,
  Spinner,
  cx,
  inputClass,
  pageWidth,
} from "../components/ui";
import {
  api,
  errorMessage,
  type Account,
  type BucketList,
  type PlanSummary,
  type Server,
  type ServerDir,
  type SourceInfo,
  type SourceSet,
} from "../lib/api";
import { bucketCache, type Location } from "../lib/browseCache";
import { count, formatBytes } from "../lib/format";
import { isFinished, pauseJob, resumeJob, upsertJob, useJob } from "../lib/transfers";
import { useAccounts } from "../lib/useAccounts";

type Source =
  | { kind: "local"; set: SourceSet; contents: boolean }
  | { kind: "r2"; accountId: string; bucket: string }
  | { kind: "s3"; info: SourceInfo; prefix: string }
  | { kind: "server"; server: Server; path: string; contents: boolean };

type Kind = "local" | "server" | "r2" | "s3";

const asDir = (p: string) => (p.endsWith("/") ? p : `${p}/`);
const parentOf = (p: string) => {
  const i = p.replace(/\/+$/, "").lastIndexOf("/");
  return i <= 0 ? "/" : p.slice(0, i);
};

const SUPER_SLURPER = "https://developers.cloudflare.com/r2/data-migration/super-slurper/";
/** From here on a migration from S3 points to Super Slurper. */
const SLURPER_BYTES = 100e9;
const SLURPER_FILES = 1_000_000;

const sourceHost = (i: SourceInfo) => (i.endpoint ? i.endpoint.replace(/^https?:\/\//, "") : "Amazon S3");

/** Survives leaving the page, so a running migration is still shown on return. */
const saved: { kind: Kind; source: Source | null; dest: Location | null; jobId: string | null } = {
  kind: "local",
  source: null,
  dest: null,
  jobId: null,
};

const FREE_A = 1_000_000;
const FREE_B = 10_000_000;

export default function Migrate() {
  const { accounts, loading, error } = useAccounts();
  const [kind, setKind] = useState<Kind>(saved.kind);
  const [source, setSource] = useState<Source | null>(saved.source);
  const [dest, setDest] = useState<Location | null>(saved.dest);
  const [jobId, setJobId] = useState<string | null>(saved.jobId);
  const [plan, setPlan] = useState<PlanSummary | null>(null);
  const [replace, setReplace] = useState(false);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState<"pick" | "scan" | "start" | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    Object.assign(saved, { kind, source, dest, jobId });
  }, [kind, source, dest, jobId]);

  // A plan belongs to one source and destination; changing either drops it.
  function dropPlan() {
    if (plan) api.discardPlan(plan.id).catch(() => {});
    setPlan(null);
  }
  function changeSource(s: Source | null) {
    dropPlan();
    setSource(s);
    setNote(null);
  }

  async function pickFolder() {
    setBusy("pick");
    setNote(null);
    try {
      const set = await api.pickUploadSources(true);
      if (set) changeSource({ kind: "local", set, contents: source?.kind === "local" ? source.contents : true });
    } catch (e) {
      setNote(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  async function scan() {
    if (!source || !dest) return;
    dropPlan();
    setBusy("scan");
    setNote(null);
    try {
      const p =
        source.kind === "local"
          ? await api.planUpload(source.set.token, dest.accountId, dest.bucket, dest.prefix, source.contents)
          : source.kind === "server"
            ? await api.planServerUpload({
                mode: "copy",
                serverId: source.server.id,
                base: asDir(parentOf(source.path)),
                selections: [asDir(source.path)],
                contents: source.contents,
                accountId: dest.accountId,
                bucket: dest.bucket,
                prefix: dest.prefix,
                label: `${source.server.name}:${source.path} to ${dest.bucket}/${dest.prefix}`,
              })
          : source.kind === "s3"
            ? await api.planCopy({
                mode: "copy",
                srcAccountId: "",
                srcBucket: source.info.bucket,
                basePrefix: source.prefix,
                selections: [source.prefix],
                dstAccountId: dest.accountId,
                dstBucket: dest.bucket,
                dstPrefix: dest.prefix,
                label: `${sourceHost(source.info)}/${source.info.bucket}/${source.prefix} to ${dest.bucket}/${dest.prefix}`,
                srcExternal: source.info,
              })
            : await api.planCopy({
              mode: "copy",
              srcAccountId: source.accountId,
              srcBucket: source.bucket,
              basePrefix: "",
              selections: [""],
              dstAccountId: dest.accountId,
              dstBucket: dest.bucket,
              dstPrefix: dest.prefix,
              label: `${source.bucket} to ${dest.bucket}/${dest.prefix}`,
            });
      setPlan(p);
      setReplace(false);
      // The picked folder's token is used up by planning; keep the name for display.
      if (source.kind === "local") setSource({ ...source, set: { ...source.set, token: "" } });
    } catch (e) {
      setNote(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  async function start() {
    if (!plan) return;
    setBusy("start");
    setNote(null);
    try {
      const job = await api.startPlan(plan.id, replace, true);
      upsertJob(job);
      setPlan(null);
      setJobId(job.id);
    } catch (e) {
      setNote(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  function reset() {
    dropPlan();
    setSource(null);
    setDest(null);
    setJobId(null);
    setNote(null);
  }

  const byId = (id: string) => accounts.find((a) => a.id === id);

  return (
    <>
      <PageHeader title="Migrate" />
      <section className={cx(pageWidth, "space-y-4 p-8")}>
        {error && <Notice tone="error">{error}</Notice>}
        {loading ? (
          <Spinner label="Loading accounts" />
        ) : accounts.length === 0 ? (
          <EmptyState title="Add an account first">
            A migration copies into one of your R2 accounts. <Link to="/accounts" className="underline">Add an account</Link>
          </EmptyState>
        ) : jobId ? (
          <RunStep jobId={jobId} onDone={reset} />
        ) : (
          <>
            <Step n={1} title="Source">
              <div className="grid grid-cols-4 gap-2">
                <KindOption
                  icon={<HardDrive size={16} />}
                  title="This computer"
                  hint="A folder, or a mounted drive"
                  on={kind === "local"}
                  onClick={() => {
                    setKind("local");
                    if (source?.kind !== "local") changeSource(null);
                  }}
                />
                <KindOption
                  icon={<ServerIcon size={16} />}
                  title="Server"
                  hint="A folder over SSH"
                  on={kind === "server"}
                  onClick={() => {
                    setKind("server");
                    if (source?.kind !== "server") changeSource(null);
                  }}
                />
                <KindOption
                  icon={<Database size={16} />}
                  title="R2 bucket"
                  hint="A whole bucket, any account"
                  on={kind === "r2"}
                  onClick={() => {
                    setKind("r2");
                    if (source?.kind !== "r2") changeSource(null);
                  }}
                />
                <KindOption
                  icon={<Cloud size={16} />}
                  title="Other S3 service"
                  hint="Amazon S3, MinIO, Wasabi, B2"
                  on={kind === "s3"}
                  onClick={() => {
                    setKind("s3");
                    if (source?.kind !== "s3") changeSource(null);
                  }}
                />
              </div>

              {kind === "local" ? (
                <div className="mt-4 space-y-3">
                  <div className="flex items-center gap-3">
                    <Button onClick={pickFolder} loading={busy === "pick"}>
                      {source?.kind === "local" ? "Choose another folder…" : "Choose folder…"}
                    </Button>
                    {source?.kind === "local" && (
                      <span className="flex min-w-0 items-center gap-2 text-sm">
                        <Folder size={16} className="shrink-0 fill-sunken text-fg-2" />
                        <span className="truncate font-mono">{source.set.names[0]}</span>
                      </span>
                    )}
                  </div>
                  {source?.kind === "local" && (
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={source.contents}
                        onChange={(e) => {
                          dropPlan();
                          setSource({ ...source, contents: e.target.checked });
                        }}
                      />
                      Copy what's inside the folder, without the folder itself
                    </label>
                  )}
                </div>
              ) : kind === "server" ? (
                <ServerSource
                  value={source?.kind === "server" ? source : null}
                  onChange={(s) => changeSource(s ? { kind: "server", ...s } : null)}
                />
              ) : kind === "s3" ? (
                <S3Source
                  value={source?.kind === "s3" ? source : null}
                  onChange={(s) => changeSource(s ? { kind: "s3", ...s } : null)}
                />
              ) : (
                <BucketSource
                  accounts={accounts}
                  value={source?.kind === "r2" ? source : null}
                  onChange={(accountId, bucket) => changeSource(bucket ? { kind: "r2", accountId, bucket } : null)}
                />
              )}
            </Step>

            <Step n={2} title="Destination" disabled={!source}>
              <div className="flex items-center gap-3">
                <Button onClick={() => setPicking(true)} disabled={!source}>
                  {dest ? "Change…" : "Choose destination…"}
                </Button>
                {dest && <Place account={byId(dest.accountId)} bucket={dest.bucket} prefix={dest.prefix} />}
              </div>
              {source?.kind === "r2" && dest && dest.accountId !== source.accountId && (
                <p className="mt-2 text-xs text-fg-3">
                  Between accounts the data streams through this computer. Inside one account R2 copies on its side.
                </p>
              )}
              {(source?.kind === "s3" || source?.kind === "server") && dest && (
                <p className="mt-2 text-xs text-fg-3">
                  {source.kind === "server"
                    ? "Files pass through this computer, so the speed depends on both connections"
                    : "The data streams through this computer"}
                </p>
              )}
            </Step>

            <Step n={3} title="Check and start" disabled={!source || !dest}>
              {!plan ? (
                <div className="flex items-center gap-3">
                  <Button
                    onClick={scan}
                    loading={busy === "scan"}
                    disabled={!source || !dest || (source.kind === "local" && !source.set.token)}
                  >
                    Scan
                  </Button>
                  <span className="text-xs text-fg-3">
                    {source?.kind === "local" && !source.set.token
                      ? "Choose the folder again to scan it again"
                      : "Lists the source and what's already at the destination. Nothing is copied yet"}
                  </span>
                </div>
              ) : (
                <Review
                  slurper={source?.kind === "s3"}
                  plan={plan}
                  replace={replace}
                  onReplace={setReplace}
                  onStart={start}
                  starting={busy === "start"}
                />
              )}
            </Step>

            {note && <Notice tone="error">{note}</Notice>}
          </>
        )}
      </section>

      {picking && source && (
        <DestinationPicker
          mode="copy"
          itemCount={1}
          title="Migrate to"
          streamNote={source.kind === "r2"}
          source={
            dest ??
            (source.kind === "r2"
              ? { accountId: source.accountId, bucket: source.bucket, prefix: "" }
              : { accountId: accounts[0].id, bucket: "", prefix: "" })
          }
          accounts={accounts}
          busy={false}
          onPick={(d) => {
            dropPlan();
            setDest(d);
            setPicking(false);
          }}
          onCancel={() => setPicking(false)}
        />
      )}
    </>
  );
}

function Step({
  n,
  title,
  disabled,
  children,
}: {
  n: number;
  title: string;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className={cx("card p-5", disabled && "opacity-50")} aria-disabled={disabled}>
      <h2 className="mb-3 flex items-center gap-2 text-base font-medium">
        <span className="font-mono text-fg-3 tabular-nums">{n}</span>
        {title}
      </h2>
      <div className={cx(disabled && "pointer-events-none")}>{children}</div>
    </div>
  );
}

function KindOption({
  icon,
  title,
  hint,
  on,
  disabled,
  onClick,
}: {
  icon: React.ReactNode;
  title: string;
  hint: string;
  on?: boolean;
  disabled?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      role="radio"
      aria-checked={!!on}
      disabled={disabled}
      onClick={onClick}
      className={cx(
        "rounded-lg border px-3 py-2.5 text-left transition-colors duration-150 ease-out",
        "disabled:pointer-events-none disabled:opacity-50",
        on ? "border-brand-ink bg-brand-soft" : "border-line-strong hover:bg-raised",
      )}
    >
      <span className="flex items-center gap-2 text-sm font-medium">
        <span className="text-fg-3">{icon}</span>
        {title}
      </span>
      <span className="mt-0.5 block text-xs text-fg-3">{hint}</span>
    </button>
  );
}

function BucketSource({
  accounts,
  value,
  onChange,
}: {
  accounts: Account[];
  value: { accountId: string; bucket: string } | null;
  onChange: (accountId: string, bucket: string) => void;
}) {
  const [accountId, setAccountId] = useState(value?.accountId ?? accounts[0].id);
  const [list, setList] = useState<BucketList | null>(() => bucketCache.get(accountId) ?? null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const cached = bucketCache.get(accountId);
    setErr(null);
    if (cached) {
      setList(cached);
      return;
    }
    setList(null);
    let live = true;
    api
      .listBuckets(accountId)
      .then((l) => {
        bucketCache.set(accountId, l);
        if (live) setList(l);
      })
      .catch((e) => live && setErr(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [accountId]);

  return (
    <div className="mt-4 grid max-w-2xl grid-cols-2 gap-4">
      {/* Not <Field>: a <label> around the list would re-open it on every click. */}
      <div>
        <span className="text-xs font-medium text-fg-2">Account</span>
        <Select
          className="mt-1"
          aria-label="Account"
          value={accountId}
          options={accounts.map((a) => ({ value: a.id, label: a.name, leading: <AccountDot color={a.color} /> }))}
          onChange={(id) => {
            setAccountId(id);
            onChange(id, "");
          }}
        />
      </div>
      <div>
        <span className="text-xs font-medium text-fg-2">Bucket</span>
        <Select
          className="mt-1"
          aria-label="Bucket"
          value={value?.bucket ?? ""}
          disabled={!list}
          placeholder={list ? "Choose a bucket" : err ? "Can't list buckets" : "Loading buckets"}
          options={(list?.buckets ?? []).map((b) => ({
            value: b.name,
            label: b.name,
            leading: <Database size={14} className="shrink-0 text-fg-3" />,
          }))}
          onChange={(name) => onChange(accountId, name)}
        />
        {err && <p className="mt-1 text-xs text-danger-ink">{err}</p>}
      </div>
    </div>
  );
}

function S3Source({
  value,
  onChange,
}: {
  value: { info: SourceInfo; prefix: string } | null;
  onChange: (s: { info: SourceInfo; prefix: string } | null) => void;
}) {
  const [form, setForm] = useState(() => ({
    endpoint: value?.info.endpoint ?? "",
    region: value?.info.region ?? "us-east-1",
    bucket: value?.info.bucket ?? "",
    folder: value?.prefix ?? "",
    accessKeyId: value?.info.accessKeyId ?? "",
    secretAccessKey: "",
    pathStyle: value?.info.pathStyle ?? true,
  }));
  const [checking, setChecking] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const v = e.target.type === "checkbox" ? e.target.checked : e.target.value;
    setForm((f) => ({ ...f, [k]: v }));
    setErr(null);
    if (value) onChange(null);
  };

  async function check() {
    setChecking(true);
    setErr(null);
    try {
      const info = await api.checkS3Source({
        endpoint: form.endpoint,
        region: form.region,
        bucket: form.bucket,
        accessKeyId: form.accessKeyId,
        secretAccessKey: form.secretAccessKey,
        pathStyle: form.pathStyle,
      });
      const folder = form.folder.trim().replace(/^\/+/, "");
      onChange({ info, prefix: folder && !folder.endsWith("/") ? `${folder}/` : folder });
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setChecking(false);
    }
  }

  return (
    <div className="mt-4 max-w-2xl space-y-4">
      <div className="grid grid-cols-3 gap-4">
        <div className="col-span-2">
          <Field label="Endpoint" hint="Leave empty for Amazon S3">
            <input
              className={inputClass}
              value={form.endpoint}
              onChange={set("endpoint")}
              placeholder="https://s3.wasabisys.com"
              spellCheck={false}
            />
          </Field>
        </div>
        <Field label="Region">
          <input className={inputClass} value={form.region} onChange={set("region")} spellCheck={false} />
        </Field>
        <Field label="Bucket">
          <input className={inputClass} value={form.bucket} onChange={set("bucket")} spellCheck={false} />
        </Field>
        <div className="col-span-2">
          <Field label="Folder" hint="Optional. Only this folder is copied, without its name">
            <input
              className={inputClass}
              value={form.folder}
              onChange={set("folder")}
              placeholder="Whole bucket"
              spellCheck={false}
            />
          </Field>
        </div>
        <Field label="Access Key ID">
          <input
            className={cx(inputClass, "font-mono")}
            value={form.accessKeyId}
            onChange={set("accessKeyId")}
            spellCheck={false}
            autoComplete="off"
          />
        </Field>
        <div className="col-span-2">
          <Field label="Secret Access Key" hint="Kept in memory, and in the keychain only while a migration needs it">
            <input
              type="password"
              className={cx(inputClass, "font-mono")}
              value={form.secretAccessKey}
              onChange={set("secretAccessKey")}
              placeholder={value ? "Checked" : ""}
              autoComplete="off"
            />
          </Field>
        </div>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={form.pathStyle} onChange={set("pathStyle")} />
        Path-style requests (MinIO and most self-hosted services)
      </label>
      <div className="flex items-center gap-3">
        <Button onClick={check} loading={checking} disabled={!form.bucket || !form.accessKeyId || !form.secretAccessKey}>
          Check connection
        </Button>
        {value && !err && (
          <span className="text-xs text-ok-ink">
            Connected to {sourceHost(value.info)}/{value.info.bucket}
          </span>
        )}
      </div>
      {err && <Notice tone="error">{err}</Notice>}
    </div>
  );
}

type DirLoad = { status: "loading" } | { status: "ok"; data: ServerDir } | { status: "error"; error: string };

/** A server and one of its folders. Listing server folders costs nothing. */
function ServerSource({
  value,
  onChange,
}: {
  value: { server: Server; path: string; contents: boolean } | null;
  onChange: (s: { server: Server; path: string; contents: boolean } | null) => void;
}) {
  const [servers, setServers] = useState<Server[] | null>(null);
  const [serverId, setServerId] = useState(value?.server.id ?? "");
  const [dir, setDir] = useState<DirLoad>({ status: "loading" });
  const [path, setPath] = useState(value?.path ?? "");

  useEffect(() => {
    api
      .listServers()
      .then((list) => {
        setServers(list);
        if (!serverId && list.length > 0) setServerId(list[0].id);
      })
      .catch((e) => setDir({ status: "error", error: errorMessage(e) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!serverId) return;
    let live = true;
    setDir({ status: "loading" });
    api
      .listServerDir(serverId, path)
      .then((data) => {
        if (!live) return;
        setDir({ status: "ok", data });
        if (data.path !== path) setPath(data.path);
      })
      .catch((e) => live && setDir({ status: "error", error: errorMessage(e) }));
    return () => {
      live = false;
    };
  }, [serverId, path]);

  const server = servers?.find((s) => s.id === serverId);
  const current = dir.status === "ok" ? dir.data.path : path;
  const chosen = value && value.server.id === serverId && value.path === current;
  const go = (p: string) => {
    if (value) onChange(null);
    setPath(p);
  };

  if (servers && servers.length === 0) {
    return (
      <p className="mt-4 text-sm text-fg-2">
        No servers yet.{" "}
        <Link to="/accounts" className="font-medium text-brand-ink hover:underline">
          Add one in Accounts
        </Link>{" "}
        with SSH access first
      </p>
    );
  }

  return (
    <div className="mt-4 max-w-2xl space-y-3">
      <div>
        <span className="text-xs font-medium text-fg-2">Server</span>
        <Select
          className="mt-1"
          aria-label="Server"
          value={serverId}
          disabled={!servers}
          placeholder={servers ? "Choose a server" : "Loading servers"}
          options={(servers ?? []).map((s) => ({ value: s.id, label: s.name, leading: <AccountDot color={s.color} /> }))}
          onChange={(id) => {
            if (value) onChange(null);
            setServerId(id);
            setPath("");
          }}
        />
      </div>
      {serverId && (
        <div className="overflow-hidden rounded-lg border border-line-strong">
          <div className="flex h-9 items-center gap-1 border-b border-line px-1.5 text-sm">
            <IconButton size="sm" label="Up one folder" disabled={current === "/" || !current} onClick={() => go(parentOf(current))}>
              <ArrowUp size={14} />
            </IconButton>
            <span className="min-w-0 flex-1 truncate font-mono text-fg" title={current}>
              {current || "…"}
            </span>
          </div>
          <div className="h-44 overflow-auto p-1">
            {dir.status === "loading" ? (
              <div className="flex h-full items-center justify-center">
                <Spinner label={path ? "Loading folder" : `Connecting to ${server?.name ?? "the server"}`} />
              </div>
            ) : dir.status === "error" ? (
              <Notice tone="error">{dir.error}</Notice>
            ) : dir.data.folders.length === 0 ? (
              <p className="flex h-full items-center justify-center text-sm text-fg-3">
                {count(dir.data.files.length, "file")}, no folders
              </p>
            ) : (
              <ul className="space-y-0.5">
                {dir.data.folders.map((f) => (
                  <li key={f.path}>
                    <button
                      onClick={() => go(f.path)}
                      className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-raised"
                    >
                      <Folder size={16} className="shrink-0 fill-sunken text-fg-2" />
                      <span className="truncate">{f.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
      {server && dir.status === "ok" && (
        <div className="flex items-center gap-3">
          <Button
            onClick={() => onChange({ server, path: current, contents: value?.contents ?? true })}
            disabled={!!chosen}
          >
            {chosen ? "Folder chosen" : "Use this folder"}
          </Button>
          <span className="text-xs text-fg-3 tabular-nums">
            {count(dir.data.folders.length, "folder")} · {count(dir.data.files.length, "file")} here
          </span>
        </div>
      )}
      {value && chosen && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={value.contents} onChange={(e) => onChange({ ...value, contents: e.target.checked })} />
          Copy what's inside the folder, without the folder itself
        </label>
      )}
    </div>
  );
}

function Place({ account, bucket, prefix }: { account?: Account; bucket: string; prefix: string }) {
  return (
    <span className="flex min-w-0 items-center gap-2 text-sm">
      {account && <AccountDot color={account.color} />}
      <span className="shrink-0">{account?.name}</span>
      <span className="truncate font-mono text-fg-2">
        {bucket}/{prefix}
      </span>
    </span>
  );
}

function Review({
  slurper,
  plan,
  replace,
  onReplace,
  onStart,
  starting,
}: {
  /** The source is another S3 service, so large migrations can use Super Slurper. */
  slurper: boolean;
  plan: PlanSummary;
  replace: boolean;
  onReplace: (r: boolean) => void;
  onStart: () => void;
  starting: boolean;
}) {
  const ops = replace || plan.existingCount === 0 ? plan.opsAll : plan.opsNew;
  const toCopy = replace ? plan.files : plan.files - plan.existingCount;
  const toBytes = replace ? plan.bytes : plan.bytes - plan.existingBytes;
  return (
    <div className="space-y-4">
      <dl className="grid max-w-2xl grid-cols-3 gap-4">
        <Figure label="Files" value={plan.files.toLocaleString("en-US")} sub={formatBytes(plan.bytes)} />
        <Figure
          label="Already there"
          value={plan.existingCount.toLocaleString("en-US")}
          sub={plan.existingCount ? formatBytes(plan.existingBytes) : "Same name at the destination"}
        />
        <Figure
          label="Estimated requests"
          value={ops.classA.toLocaleString("en-US")}
          sub={ops.classB ? `Class A, plus ${ops.classB.toLocaleString("en-US")} Class B` : "Class A"}
        />
      </dl>

      {plan.files === 0 && <Notice>Nothing to copy, the source is empty</Notice>}
      {slurper && (plan.bytes >= SLURPER_BYTES || plan.files >= SLURPER_FILES) && (
        <Notice
          action={
            <button className="shrink-0 underline" onClick={() => openUrl(SUPER_SLURPER)}>
              Super Slurper
            </button>
          }
        >
          This is a large migration. Cloudflare's free Super Slurper copies from S3 into R2 on Cloudflare's side,
          without your computer or connection in between.
        </Notice>
      )}
      {plan.rejectedCount > 0 && (
        <Notice tone="error">
          {count(plan.rejectedCount, "item")} can't be copied{"\n"}
          {plan.rejected.join("\n")}
        </Notice>
      )}
      {(ops.classA > FREE_A / 2 || ops.classB > FREE_B / 2) && (
        <Notice>
          R2's free tier includes {FREE_A.toLocaleString("en-US")} Class A and {FREE_B.toLocaleString("en-US")} Class
          B requests a month per account. Requests above that are billed to the destination account.
        </Notice>
      )}

      {plan.existingCount > 0 && (
        <div role="radiogroup" className="space-y-1.5 text-sm">
          <label className="flex items-center gap-2">
            <input type="radio" checked={!replace} onChange={() => onReplace(false)} />
            Skip the {count(plan.existingCount, "file")} already there
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" checked={replace} onChange={() => onReplace(true)} />
            Replace them
          </label>
        </div>
      )}

      <div className="flex items-center gap-3">
        <Button variant="primary" onClick={onStart} loading={starting} disabled={toCopy === 0}>
          Start migration
        </Button>
        <span className="text-xs text-fg-3 tabular-nums">
          {count(toCopy, "file")}, {formatBytes(toBytes)}. It runs in Transfers and can be paused
        </span>
      </div>
    </div>
  );
}

function Figure({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div>
      <dt className="text-xs text-fg-3">{label}</dt>
      <dd className="mt-1 text-base font-medium tabular-nums">{value}</dd>
      <dd className="text-xs text-fg-3 tabular-nums">{sub}</dd>
    </div>
  );
}

function RunStep({ jobId, onDone }: { jobId: string; onDone: () => void }) {
  const job = useJob(jobId);
  if (!job) {
    return (
      <EmptyState title="This migration is no longer in Transfers">
        <Button className="mt-3" onClick={onDone}>
          Start a new migration
        </Button>
      </EmptyState>
    );
  }
  const finished = isFinished(job);
  const copied = job.filesDone;
  const progress = job.bytesTotal ? job.bytesDone / job.bytesTotal : job.filesTotal ? job.filesDone / job.filesTotal : 0;
  const status = {
    queued: "Waiting to start",
    listing: "Listing files",
    running: "Copying",
    verifying: "Checking the destination",
    paused: "Paused",
    done: job.filesFailed ? "Finished with errors" : "Finished",
    error: "Stopped with errors",
    canceled: "Canceled",
  }[job.status];

  return (
    <div className="card space-y-4 p-5">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="truncate text-base font-medium">{job.label}</h2>
          <p className="mt-0.5 text-xs text-fg-3">
            {status}
            {job.target && ` · to ${job.target.bucket}/${job.target.prefix}`}
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          {!finished && job.status !== "paused" ? (
            <Button onClick={() => pauseJob(job.id)}>Pause</Button>
          ) : job.status === "paused" ? (
            <Button onClick={() => resumeJob(job.id)}>Resume</Button>
          ) : job.filesFailed > 0 || job.status === "error" ? (
            <Button onClick={() => resumeJob(job.id)}>Retry failed</Button>
          ) : null}
          {finished && (
            <Button variant="primary" onClick={onDone}>
              New migration
            </Button>
          )}
        </div>
      </div>

      <ProgressBar
        className="max-w-md"
        value={finished ? 1 : progress}
        tone={job.status === "paused" ? "idle" : finished ? (job.filesFailed ? "danger" : "ok") : "brand"}
        indeterminate={job.status === "listing" || job.status === "verifying"}
      />

      <dl className="grid max-w-3xl grid-cols-4 gap-4">
        <Figure label="Copied" value={copied.toLocaleString("en-US")} sub={`of ${count(job.filesTotal, "file")}`} />
        <Figure label="Skipped" value={job.filesSkipped.toLocaleString("en-US")} sub="Already there" />
        <Figure label="Failed" value={job.filesFailed.toLocaleString("en-US")} sub={job.filesFailed ? "Can be retried" : "None"} />
        <Figure
          label="Data"
          value={formatBytes(job.bytesDone)}
          sub={`of ${formatBytes(job.bytesTotal)}`}
        />
      </dl>

      {job.status === "done" && job.verified !== null && (
        <Notice tone="ok">
          Checked at the destination: {count(job.verified, "file")} there with the same size
        </Notice>
      )}
      {job.error && <Notice tone="error">{job.error}</Notice>}
      {job.failures.length > 0 && (
        <div>
          <p className="text-xs text-fg-3">Failed files</p>
          <ul className="mt-1 max-h-40 space-y-0.5 overflow-auto font-mono text-xs text-danger-ink select-text">
            {job.failures.map((f) => (
              <li key={f} className="[overflow-wrap:anywhere]">
                {f}
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-xs text-fg-3">
        It keeps running if you leave this page, and comes back paused after a restart. Details in{" "}
        <Link to="/transfers" className="underline">
          Transfers
        </Link>
      </p>
    </div>
  );
}
