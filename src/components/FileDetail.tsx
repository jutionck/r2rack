import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { save } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Check, Copy, Download, FolderOpen, Loader2, X } from "lucide-react";
import {
  api,
  errorMessage,
  type DownloadProgress,
  type ObjectMeta,
  type TextPreview,
} from "../lib/api";
import { formatBytes, formatDate } from "../lib/format";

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

type Dl =
  | { status: "idle" }
  | { status: "running"; transferId: string; received: number; total: number }
  | { status: "done"; path: string }
  | { status: "error"; error: string };

export default function FileDetail({
  accountId,
  bucket,
  objectKey,
  name,
  onClose,
}: {
  accountId: string;
  bucket: string;
  objectKey: string;
  name: string;
  onClose: () => void;
}) {
  const [meta, setMeta] = useState<ObjectMeta | null>(null);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [dl, setDl] = useState<Dl>({ status: "idle" });

  useEffect(() => {
    api
      .headObject(accountId, bucket, objectKey)
      .then(setMeta)
      .catch((e) => setMetaError(errorMessage(e)));
  }, [accountId, bucket, objectKey]);

  async function download() {
    const dest = await save({ defaultPath: name, title: "Simpan file" });
    if (!dest) return;
    const transferId = crypto.randomUUID();
    setDl({ status: "running", transferId, received: 0, total: meta?.size ?? 0 });
    const unlisten = await listen<DownloadProgress>("download-progress", (e) => {
      if (e.payload.transferId !== transferId) return;
      setDl((d) =>
        d.status === "running" ? { ...d, received: e.payload.received, total: e.payload.total } : d,
      );
    });
    try {
      await api.downloadObject(transferId, accountId, bucket, objectKey, dest);
      setDl({ status: "done", path: dest });
    } catch (e) {
      setDl({ status: "error", error: errorMessage(e) });
    } finally {
      unlisten();
    }
  }

  async function copyKey() {
    await navigator.clipboard.writeText(objectKey);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  }

  const kind = meta ? kindOf(name, meta.contentType) : null;

  return (
    <aside className="flex w-96 shrink-0 flex-col border-l border-neutral-200 bg-white">
      <div className="flex items-start gap-2 border-b border-neutral-200 px-4 py-3">
        <p className="min-w-0 flex-1 text-sm font-medium break-all select-text">{name}</p>
        <button onClick={onClose} className="rounded p-1 text-neutral-500 hover:bg-neutral-100" aria-label="Tutup">
          <X size={15} />
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-auto p-4">
        {/* Preview */}
        <div className="overflow-hidden rounded-md border border-neutral-200 bg-neutral-50">
          {metaError ? (
            <p className="p-3 text-xs text-red-700">{metaError}</p>
          ) : !meta || !kind ? (
            <div className="flex h-40 items-center justify-center">
              <Loader2 size={16} className="animate-spin text-neutral-400" />
            </div>
          ) : (
            <Preview kind={kind} accountId={accountId} bucket={bucket} objectKey={objectKey} name={name} />
          )}
        </div>

        {/* Download */}
        <div className="space-y-2">
          {dl.status === "running" ? (
            <div className="space-y-1.5">
              <div className="h-1.5 overflow-hidden rounded-full bg-neutral-100">
                <div
                  className="h-full bg-brand transition-[width]"
                  style={{ width: `${dl.total ? Math.min(100, (dl.received / dl.total) * 100) : 0}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-xs text-neutral-500">
                <span className="tabular-nums">
                  {formatBytes(dl.received)} / {formatBytes(dl.total)}
                </span>
                <button
                  onClick={() => api.cancelDownload(dl.transferId)}
                  className="rounded px-2 py-0.5 text-neutral-600 hover:bg-neutral-100"
                >
                  Batal
                </button>
              </div>
            </div>
          ) : (
            <button
              onClick={download}
              className="flex w-full items-center justify-center gap-1.5 rounded-md bg-neutral-900 px-3 py-2 text-sm font-medium text-white hover:bg-neutral-800"
            >
              <Download size={15} />
              Download
            </button>
          )}
          {dl.status === "done" && (
            <div className="flex items-center justify-between rounded-md bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
              <span>Tersimpan.</span>
              <button
                onClick={() => revealItemInDir(dl.path)}
                className="flex items-center gap-1 font-medium hover:underline"
              >
                <FolderOpen size={13} /> Tampilkan
              </button>
            </div>
          )}
          {dl.status === "error" && (
            <p className="rounded-md bg-red-50 px-3 py-2 text-xs text-red-800">{dl.error}</p>
          )}
        </div>

        {/* Metadata */}
        <dl className="space-y-2.5 text-xs">
          <Meta label="Key">
            <span className="flex items-start gap-1.5">
              <span className="min-w-0 flex-1 font-mono break-all select-text">{objectKey}</span>
              <button onClick={copyKey} title="Salin key" className="shrink-0 text-neutral-400 hover:text-neutral-700">
                {copied ? <Check size={13} /> : <Copy size={13} />}
              </button>
            </span>
          </Meta>
          <Meta label="Bucket">{bucket}</Meta>
          {meta && (
            <>
              <Meta label="Ukuran">
                {formatBytes(meta.size)}{" "}
                <span className="text-neutral-400">({meta.size.toLocaleString("id-ID")} byte)</span>
              </Meta>
              <Meta label="Tipe">{meta.contentType ?? "—"}</Meta>
              <Meta label="Diubah">{formatDate(meta.lastModified)}</Meta>
              <Meta label="ETag">
                <span className="font-mono break-all select-text">{meta.etag ?? "—"}</span>
              </Meta>
              {Object.entries(meta.metadata).map(([k, v]) => (
                <Meta key={k} label={k}>
                  <span className="break-all select-text">{v}</span>
                </Meta>
              ))}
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
      <dt className="text-neutral-500">{label}</dt>
      <dd className="mt-0.5 text-neutral-900">{children}</dd>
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
        : api.presignObject(accountId, bucket, objectKey).then(setUrl);
    p.catch((e) => setError(errorMessage(e)));
  }, [kind, accountId, bucket, objectKey]);

  if (kind === "none") {
    return <p className="p-6 text-center text-xs text-neutral-500">Preview tidak tersedia untuk tipe file ini.</p>;
  }
  if (error) return <p className="p-3 text-xs text-red-700">{error}</p>;
  if (!url && !text) {
    return (
      <div className="flex h-40 items-center justify-center">
        <Loader2 size={16} className="animate-spin text-neutral-400" />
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
      return <iframe src={url!} title={name} className="h-96 w-full bg-white" />;
    case "text":
      return (
        <div>
          <pre className="max-h-96 overflow-auto p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all select-text">
            {text!.text}
          </pre>
          {text!.truncated && (
            <p className="border-t border-neutral-200 px-3 py-1.5 text-[11px] text-neutral-500">
              Hanya 256 KB pertama yang ditampilkan.
            </p>
          )}
        </div>
      );
  }
}
