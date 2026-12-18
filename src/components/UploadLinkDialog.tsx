import { createPortal } from "react-dom";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { Button, DialogActions, Notice, Select, inputClass } from "./ui";
import { api, errorMessage, type UploadLink } from "../lib/api";

const SPANS = [
  { value: "3600", label: "1 hour" },
  { value: "86400", label: "1 day" },
  { value: String(7 * 86400), label: "7 days" },
];

/**
 * A link that lets someone without r2rack upload one file into this folder. The link
 * opens r2rack's upload page, which sends the file from their browser straight to R2;
 * the bucket's CORS has to allow that page, and the dialog offers to add the rule.
 */
export default function UploadLinkDialog({
  accountId,
  bucket,
  prefix,
  onClose,
}: {
  accountId: string;
  bucket: string;
  /** Folder the file lands in, "" or ending in "/". */
  prefix: string;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [secs, setSecs] = useState("86400");
  const [link, setLink] = useState<UploadLink | null>(null);
  const [busy, setBusy] = useState(false);
  const [allowing, setAllowing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => input.current?.focus(), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && !busy && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function reset() {
    setLink(null);
    setCopied(false);
    setError(null);
  }

  const clean = name.trim();
  const nameError = clean.includes("/") ? "Use a file name without slashes" : null;
  const span = SPANS.find((s) => s.value === secs)?.label ?? "";

  async function create(e: FormEvent) {
    e.preventDefault();
    if (!clean || nameError) return;
    setBusy(true);
    setError(null);
    try {
      setLink(await api.createUploadLink(accountId, bucket, prefix + clean, Number(secs)));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function allow() {
    setAllowing(true);
    setError(null);
    try {
      await api.allowUploadPage(accountId, bucket);
      setLink((l) => l && { ...l, corsReady: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setAllowing(false);
    }
  }

  async function copy() {
    if (!link) return;
    try {
      await writeText(link.link);
      setCopied(true);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return createPortal(
    <div
      className="animate-fade fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6"
      onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}
    >
      <form
        onSubmit={create}
        role="dialog"
        aria-modal="true"
        aria-labelledby="upload-link-title"
        className="animate-enter w-full max-w-md rounded-2xl bg-surface p-6 shadow-[0_8px_24px_rgba(0,0,0,0.12)] ring-1 ring-line"
      >
        <h2 id="upload-link-title" className="text-base font-medium">
          Create upload link
        </h2>
        <p className="mt-1 text-sm text-fg-2">
          Anyone with the link can upload one file here from a browser, without r2rack or an account
        </p>

        <div className="mt-4 space-y-3">
          <div>
            <span className="text-xs font-medium text-fg-2">File name</span>
            <div className="mt-1 flex items-center gap-1 font-mono text-sm">
              <span className="max-w-40 shrink-0 truncate text-fg-3" title={`${bucket}/${prefix}`}>
                {prefix || `${bucket}/`}
              </span>
              <input
                ref={input}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  reset();
                }}
                aria-label="File name"
                placeholder="report.pdf"
                spellCheck={false}
                autoComplete="off"
                className={`${inputClass} font-mono`}
              />
            </div>
            <p className="mt-1 text-xs text-fg-3">
              {nameError ?? "The uploaded file is saved under this name, whatever it was called before"}
            </p>
          </div>
          <div>
            <span className="text-xs font-medium text-fg-2">Link works for</span>
            <Select
              value={secs}
              options={SPANS}
              onChange={(v) => {
                setSecs(v);
                reset();
              }}
              aria-label="Link works for"
              className="mt-1 w-40"
            />
          </div>
        </div>

        {link && (
          <div className="mt-4 space-y-3">
            {link.exists && (
              <Notice>A file with this name exists. An upload through the link replaces it</Notice>
            )}
            {!link.corsReady && (
              <div className="rounded-lg bg-sunken p-3 text-sm text-fg-2">
                <p>
                  The bucket doesn't accept uploads from the upload page yet. r2rack can add a CORS rule that allows
                  file uploads from r2rack.jutionck.com and keeps your other rules
                </p>
                <Button type="button" className="mt-2" loading={allowing} onClick={allow}>
                  Allow uploads from the page
                </Button>
              </div>
            )}
            <div className="flex gap-2">
              <input
                readOnly
                value={link.link}
                aria-label="Upload link"
                onFocus={(e) => e.target.select()}
                className={`${inputClass} font-mono text-xs text-fg-2`}
              />
              <Button type="button" variant="primary" onClick={copy} disabled={!link.corsReady}>
                {copied ? "Copied" : "Copy"}
              </Button>
            </div>
            <p className="text-xs text-fg-3">
              Works for {span}. Anyone who has the link can use it until then, so share it only with the person
              sending the file
            </p>
          </div>
        )}

        {error && (
          <Notice tone="error" className="mt-3">
            {error}
          </Notice>
        )}

        <DialogActions className="mt-6">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            {link ? "Done" : "Cancel"}
          </Button>
          {!link && (
            <Button type="submit" variant="primary" loading={busy} disabled={!clean || !!nameError}>
              Create link
            </Button>
          )}
        </DialogActions>
      </form>
    </div>,
    document.body,
  );
}
