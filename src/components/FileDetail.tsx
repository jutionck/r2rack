import { useEffect, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Check, Copy, Download, FolderOpen, Tags, X } from "lucide-react";
import { Button, IconButton, Notice, ProgressBar, Spinner } from "./ui";
import { api, errorMessage, type ObjectMeta, type TextPreview } from "../lib/api";
import { downloadFile } from "../lib/download";
import { formatBytes, formatDate } from "../lib/format";
import { cancelJob, onWriteFinished, useJob } from "../lib/transfers";

type Kind = "image" | "video" | "audio" | "pdf" | "text" | "none";

const EXT: Record<string, Kind> = {};
for (const e of ["png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "bmp", "ico"]) EXT[e] = "image";
for (const e of ["mp4", "webm", "mov", "m4v"]) EXT[e] = "video";
for (const e of ["mp3", "wav", "ogg", "m4a", "aac", "flac"]) EXT[e] = "audio";
EXT.pdf = "pdf";
for (const e of [
  "txt", "md", "csv", "tsv", "json", "jsonl", "xml", "yaml", "yml", "toml", "ini", "log", "env",
  "html", "css", "js", "mjs", "ts", "tsx", "jsx", "py", "rs", "go", "java", "rb", "php", "sh", "sql",
  "c", "h", "cpp", "srt", "vtt",
]) EXT[e] = "text";

function kindOf(name: string, contentType: string | null): Kind {
  const ct = (contentType ?? "").toLowerCase();
  if (ct.startsWith("image/")) return "image";
  if (ct.startsWith("video/")) return "video";
  if (ct.startsWith("audio/")) return "audio";
  if (ct === "application/pdf") return "pdf";
  if (ct.startsWith("text/") || /json|xml|yaml|javascript/.test(ct)) return "text";
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  return EXT[ext] ?? "none";
}

export default function FileDetail({
  accountId,
  bucket,
  objectKey,
  name,
  onEditMetadata,
  onClose,
}: {
  accountId: string;
  bucket: string;
  objectKey: string;
  name: string;
  onEditMetadata: () => void;
  onClose: () => void;
}) {
  const [meta, setMeta] = useState<ObjectMeta | null>(null);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [dlError, setDlError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const job = useJob(jobId);
  const active = job && !["done", "error", "canceled", "paused"].includes(job.status);

  const [reload, setReload] = useState(0);
  useEffect(() => {
    api
      .headObject(accountId, bucket, objectKey)
      .then(setMeta)
      .catch((e) => setMetaError(errorMessage(e)));
  }, [accountId, bucket, objectKey, reload]);
  // Show the new headers once a metadata edit in this bucket finishes.
  useEffect(
    () =>
      onWriteFinished((j) => {
        if (j.mode === "metadata" && j.accountId === accountId && j.bucket === bucket) setReload((n) => n + 1);
      }),
    [accountId, bucket],
  );

  async function download() {
    setDlError(null);
    setStarting(true);
    try {
      const j = await downloadFile(accountId, bucket, objectKey, name);
      if (j) setJobId(j.id);
    } catch (e) {
      setDlError(errorMessage(e));
    } finally {
      setStarting(false);
    }
  }

  async function copyKey() {
    await navigator.clipboard.writeText(objectKey);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  }

  const kind = meta ? kindOf(name, meta.contentType) : null;

  return (
    <aside className="animate-fade flex w-80 shrink-0 flex-col border-l border-line bg-surface xl:w-96">
      <div className="flex min-h-12 shrink-0 items-center gap-2 border-b border-line py-2 pr-2 pl-4">
        <p
          className="line-clamp-2 min-w-0 flex-1 text-sm font-medium [overflow-wrap:anywhere] select-text"
          title={name}
        >
          {name}
        </p>
        <IconButton label="Close panel" onClick={onClose}>
          <X size={16} />
        </IconButton>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-auto p-4">
        {/* Preview */}
        <div className="overflow-hidden rounded-xl bg-sunken ring-1 ring-line ring-inset">
          {metaError ? (
            <Notice tone="error" className="m-2">
              {metaError}
            </Notice>
          ) : !meta || !kind ? (
            <div className="flex h-40 items-center justify-center">
              <Spinner />
            </div>
          ) : (
            <Preview kind={kind} accountId={accountId} bucket={bucket} objectKey={objectKey} name={name} />
          )}
        </div>

        {/* Download */}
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
            <Button variant="primary" className="w-full" icon={<Download size={16} />} loading={starting} onClick={download}>
              Download
            </Button>
          )}
          {job?.status === "done" && (
            <Notice
              tone="ok"
              action={
                <button
                  onClick={() => revealItemInDir(job.dest)}
                  className="flex shrink-0 items-center gap-1 font-medium hover:underline"
                >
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
          {job?.cancelError && <Notice tone="error">{job.cancelError}</Notice>}
        </div>

        {/* Metadata */}
        <dl className="space-y-3 border-t border-line pt-4 text-xs">
          <Meta label="Key">
            <span className="flex items-start gap-1.5">
              <span className="min-w-0 flex-1 font-mono [overflow-wrap:anywhere] select-text">{objectKey}</span>
              <IconButton size="sm" label={copied ? "Copied" : "Copy key"} onClick={copyKey} className="-mt-1">
                {copied ? <Check size={14} className="text-ok-ink" /> : <Copy size={14} />}
              </IconButton>
            </span>
          </Meta>
          <Meta label="Bucket">{bucket}</Meta>
          {meta && (
            <>
              <Meta label="Size">
                <span className="tabular-nums">
                  {formatBytes(meta.size)}{" "}
                  <span className="text-fg-3">({meta.size.toLocaleString("en-US")} bytes)</span>
                </span>
              </Meta>
              <Meta label="Type">
                <span className="font-mono">{meta.contentType ?? "—"}</span>
              </Meta>
              {meta.cacheControl && (
                <Meta label="Cache-Control">
                  <span className="font-mono [overflow-wrap:anywhere] select-text">{meta.cacheControl}</span>
                </Meta>
              )}
              {meta.contentDisposition && (
                <Meta label="Content-Disposition">
                  <span className="font-mono [overflow-wrap:anywhere] select-text">{meta.contentDisposition}</span>
                </Meta>
              )}
              {meta.contentEncoding && (
                <Meta label="Content-Encoding">
                  <span className="font-mono">{meta.contentEncoding}</span>
                </Meta>
              )}
              {meta.contentLanguage && (
                <Meta label="Content-Language">
                  <span className="font-mono">{meta.contentLanguage}</span>
                </Meta>
              )}
              <Meta label="Modified">
                <span className="tabular-nums">{formatDate(meta.lastModified)}</span>
              </Meta>
              <Meta label="ETag">
                <span className="font-mono [overflow-wrap:anywhere] select-text">{meta.etag ?? "—"}</span>
              </Meta>
              {Object.entries(meta.metadata).map(([k, v]) => (
                <Meta key={k} label={k}>
                  <span className="[overflow-wrap:anywhere] select-text">{v}</span>
                </Meta>
              ))}
            </>
          )}
        </dl>
        {meta && (
          <Button size="sm" variant="ghost" icon={<Tags size={14} />} onClick={onEditMetadata}>
            Edit metadata
          </Button>
        )}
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

function Preview({
  kind,
  accountId,
  bucket,
  objectKey,
  name,
}: {
  kind: Kind;
  accountId: string;
  bucket: string;
  objectKey: string;
  name: string;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [text, setText] = useState<TextPreview | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (kind === "none") return;
    const p =
      kind === "text"
        ? api.previewText(accountId, bucket, objectKey).then(setText)
        : api.presignObject(accountId, bucket, objectKey, kind === "pdf" ? "application/pdf" : undefined).then(setUrl);
    p.catch((e) => setError(errorMessage(e)));
  }, [kind, accountId, bucket, objectKey]);

  if (kind === "none") {
    return <p className="px-6 py-10 text-center text-xs text-fg-3">No preview for this file type</p>;
  }
  if (error) {
    return (
      <Notice tone="error" className="m-2">
        {error}
      </Notice>
    );
  }
  if (!url && !text) {
    return (
      <div className="flex h-40 items-center justify-center">
        <Spinner />
      </div>
    );
  }

  switch (kind) {
    case "image":
      return <img src={url!} alt={name} className="mx-auto max-h-80 object-contain" />;
    case "video":
      return <video src={url!} controls className="max-h-80 w-full bg-black" />;
    case "audio":
      return <audio src={url!} controls className="w-full p-2" />;
    case "pdf":
      return <iframe src={url!} title={name} className="h-96 w-full bg-surface" />;
    case "text":
      return (
        <div>
          <pre className="max-h-96 overflow-auto p-3 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere] text-fg select-text">
            {text!.text}
          </pre>
          {text!.truncated && (
            <p className="border-t border-line px-3 py-2 text-xs text-fg-3">
              Showing the first 256 KB only
            </p>
          )}
        </div>
      );
  }
}
