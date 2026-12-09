// Migration wizard: move a whole local folder or R2 bucket into R2, in four steps.
// It plans with the same commands as Browser upload/copy and runs as one saved
// transfer job, so it pauses, resumes after a restart and retries like any other.
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Database, Folder, HardDrive, Server } from "lucide-react";
import PageHeader from "../components/PageHeader";
import DestinationPicker from "../components/DestinationPicker";
import { AccountDot, Button, EmptyState, Field, Notice, ProgressBar, Spinner, cx, inputClass } from "../components/ui";
import { api, errorMessage, type Account, type BucketList, type PlanSummary, type SourceSet } from "../lib/api";
import { bucketCache, type Location } from "../lib/browseCache";
import { count, formatBytes } from "../lib/format";
import { isFinished, pauseJob, resumeJob, upsertJob, useJob } from "../lib/transfers";
import { useAccounts } from "../lib/useAccounts";

type Source =
  | { kind: "local"; set: SourceSet; contents: boolean }
  | { kind: "r2"; accountId: string; bucket: string };

type Kind = "local" | "r2";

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
      const job = await api.startPlan(plan.id, replace);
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
      <section className="max-w-3xl space-y-4 p-8">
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
              <div className="grid grid-cols-3 gap-2">
                <KindOption
                  icon={<HardDrive size={16} />}
                  title="Folder on this computer"
                  hint="Or a mounted server folder"
                  on={kind === "local"}
                  onClick={() => {
                    setKind("local");
                    if (source?.kind !== "local") changeSource(null);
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
                  icon={<Server size={16} />}
                  title="Other S3 service"
                  hint="Coming in a later version"
                  disabled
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
    <div className="mt-4 grid grid-cols-2 gap-4">
      <Field label="Account">
        <select
          className={inputClass}
          value={accountId}
          onChange={(e) => {
            setAccountId(e.target.value);
            onChange(e.target.value, "");
          }}
        >
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Bucket" hint={err ?? undefined}>
        <select
          className={inputClass}
          value={value?.bucket ?? ""}
          disabled={!list}
          onChange={(e) => onChange(accountId, e.target.value)}
        >
          <option value="">{list ? "Choose a bucket" : err ? "Can't list buckets" : "Loading buckets"}</option>
          {list?.buckets.map((b) => (
            <option key={b.name} value={b.name}>
              {b.name}
            </option>
          ))}
        </select>
      </Field>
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
  plan,
  replace,
  onReplace,
  onStart,
  starting,
}: {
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
      <dl className="grid grid-cols-3 gap-4">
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
        value={finished ? 1 : progress}
        tone={job.status === "paused" ? "idle" : finished ? (job.filesFailed ? "danger" : "ok") : "brand"}
      />

      <dl className="grid grid-cols-4 gap-4">
        <Figure label="Copied" value={copied.toLocaleString("en-US")} sub={`of ${count(job.filesTotal, "file")}`} />
        <Figure label="Skipped" value={job.filesSkipped.toLocaleString("en-US")} sub="Already there" />
        <Figure label="Failed" value={job.filesFailed.toLocaleString("en-US")} sub={job.filesFailed ? "Can be retried" : "None"} />
        <Figure
          label="Data"
          value={formatBytes(job.bytesDone)}
          sub={`of ${formatBytes(job.bytesTotal)}`}
        />
      </dl>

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
