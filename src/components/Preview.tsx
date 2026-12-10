import { useEffect, useState } from "react";
import { Notice, Spinner, cx } from "./ui";
import { api, errorMessage, type TextPreview } from "../lib/api";

export type Kind = "image" | "video" | "audio" | "pdf" | "text" | "none";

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

/** What kind of preview a file gets: from its Content-Type, else its extension. */
export function kindOf(name: string, contentType: string | null): Kind {
  const ct = (contentType ?? "").toLowerCase();
  if (ct.startsWith("image/")) return "image";
  if (ct.startsWith("video/")) return "video";
  if (ct.startsWith("audio/")) return "audio";
  if (ct === "application/pdf") return "pdf";
  if (ct.startsWith("text/") || /json|xml|yaml|javascript/.test(ct)) return "text";
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  return EXT[ext] ?? "none";
}

/**
 * Image, video, audio and PDF load from a short-lived signed link; text loads its
 * first 256 KB. `large` fills the space it's given (the full-window viewer).
 */
export default function Preview({
  kind,
  accountId,
  bucket,
  objectKey,
  name,
  large = false,
  serverId,
}: {
  kind: Kind;
  accountId: string;
  bucket: string;
  /** Object key, or the file's path when `serverId` is set. */
  objectKey: string;
  name: string;
  large?: boolean;
  /** Read from one of your servers instead of R2. */
  serverId?: string;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [text, setText] = useState<TextPreview | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setUrl(null);
    setText(null);
    setError(null);
    if (kind === "none") return;
    let live = true;
    const p = serverId
      ? kind === "text"
        ? api.serverText(serverId, objectKey).then((t) => live && setText(t))
        : api.serverPreviewLink(serverId, objectKey).then((u) => live && setUrl(u))
      : kind === "text"
        ? api.previewText(accountId, bucket, objectKey).then((t) => live && setText(t))
        : api
            .presignObject(accountId, bucket, objectKey, kind === "pdf" ? "application/pdf" : undefined)
            .then((u) => live && setUrl(u));
    p.catch((e) => live && setError(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [kind, accountId, bucket, objectKey, serverId]);

  if (kind === "none") {
    return (
      <p className={cx("px-6 text-center text-fg-3", large ? "rounded-xl bg-surface py-8 text-sm" : "py-10 text-xs")}>
        No preview for this file type
      </p>
    );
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
      <div className={cx("flex items-center justify-center", large ? "h-full" : "h-40")}>
        <Spinner />
      </div>
    );
  }

  switch (kind) {
    case "image":
      return <img src={url!} alt={name} className={large ? "max-h-full max-w-full object-contain" : "mx-auto max-h-80 object-contain"} />;
    case "video":
      return <video src={url!} controls autoPlay={large} className={large ? "max-h-full max-w-full bg-black" : "max-h-80 w-full bg-black"} />;
    case "audio":
      return <audio src={url!} controls autoPlay={large} className={large ? "w-full max-w-lg" : "w-full p-2"} />;
    case "pdf":
      return <iframe src={url!} title={name} className={large ? "h-full w-full rounded-lg bg-surface" : "h-96 w-full bg-surface"} />;
    case "text":
      return (
        <div className={large ? "flex h-full w-full max-w-4xl flex-col overflow-hidden rounded-xl bg-surface ring-1 ring-line" : ""}>
          <pre
            className={cx(
              "overflow-auto font-mono whitespace-pre-wrap [overflow-wrap:anywhere] text-fg select-text",
              large ? "min-h-0 flex-1 p-5 text-sm" : "max-h-96 p-3 text-xs",
            )}
          >
            {text!.text}
          </pre>
          {text!.truncated && (
            <p className="border-t border-line px-3 py-2 text-xs text-fg-3">Showing the first 256 KB only</p>
          )}
        </div>
      );
  }
}
