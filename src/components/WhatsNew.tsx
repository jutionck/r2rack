import { createPortal } from "react-dom";
import { useEffect, useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ArrowUpRight, X } from "lucide-react";
import { Button, IconButton, Notice, Spinner } from "./ui";
import { errorMessage } from "../lib/api";
import { releaseNotes, releaseUrl } from "../lib/releaseNotes";

/** Release notes of one version in a modal, rendered from the GitHub release. */
export default function WhatsNew({
  version,
  action,
  onClose,
}: {
  version: string;
  /** Primary button, e.g. "Install and restart" when the version isn't installed yet. */
  action?: ReactNode;
  onClose: () => void;
}) {
  const [notes, setNotes] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    releaseNotes(version).then(
      (n) => live && setNotes(n),
      (e) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [version]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return createPortal(
    <div
      className="animate-fade fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="whats-new-title"
        className="animate-enter flex max-h-[min(640px,100%)] w-full max-w-2xl flex-col rounded-2xl bg-surface shadow-[0_8px_24px_rgba(0,0,0,0.12)] ring-1 ring-line"
      >
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-line pr-3 pl-6">
          <h2 id="whats-new-title" className="text-base font-medium">
            What's new in r2rack {version}
          </h2>
          <IconButton label="Close" onClick={onClose}>
            <X size={16} />
          </IconButton>
        </div>

        <div className="min-h-0 flex-1 overflow-auto px-6 py-5 select-text">
          {error && <Notice tone="error">{error}</Notice>}
          {!error && notes === null && <Spinner label="Loading release notes" />}
          {notes !== null && <Markdown remarkPlugins={[remarkGfm]} components={MD}>{notes}</Markdown>}
        </div>

        <div className="flex h-16 shrink-0 items-center justify-between gap-2 border-t border-line px-6">
          <Button variant="ghost" icon={<ArrowUpRight size={16} />} onClick={() => openUrl(releaseUrl(version))}>
            View on GitHub
          </Button>
          {action ?? (
            <Button variant="primary" onClick={onClose}>
              Close
            </Button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

// Typography for the notes, from the app's type scale. Links open in the browser,
// never inside the webview.
const MD = {
  h1: ({ children }: { children?: ReactNode }) => <h3 className="mt-6 mb-2 text-base font-medium first:mt-0">{children}</h3>,
  h2: ({ children }: { children?: ReactNode }) => <h3 className="mt-6 mb-2 text-base font-medium first:mt-0">{children}</h3>,
  h3: ({ children }: { children?: ReactNode }) => <h4 className="mt-4 mb-1 text-sm font-medium">{children}</h4>,
  p: ({ children }: { children?: ReactNode }) => <p className="mt-3 text-sm text-fg-2 first:mt-0">{children}</p>,
  ul: ({ children }: { children?: ReactNode }) => <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-fg-2">{children}</ul>,
  ol: ({ children }: { children?: ReactNode }) => <ol className="mt-1 list-decimal space-y-1 pl-5 text-sm text-fg-2">{children}</ol>,
  strong: ({ children }: { children?: ReactNode }) => <strong className="font-medium text-fg">{children}</strong>,
  code: ({ children }: { children?: ReactNode }) => (
    <code className="rounded bg-raised px-1 py-0.5 font-mono text-xs text-fg">{children}</code>
  ),
  a: ({ href, children }: { href?: string; children?: ReactNode }) => (
    <a
      href={href}
      onClick={(e) => {
        e.preventDefault();
        // The opener only allows the project's own sites; anything else is ignored.
        if (href?.startsWith("https://")) openUrl(href).catch(() => {});
      }}
      className="font-medium text-brand-ink hover:underline"
    >
      {children}
    </a>
  ),
  table: ({ children }: { children?: ReactNode }) => (
    <table className="mt-3 w-full text-left text-xs text-fg-2">{children}</table>
  ),
  th: ({ children }: { children?: ReactNode }) => <th className="border-b border-line py-1.5 pr-4 font-medium text-fg">{children}</th>,
  td: ({ children }: { children?: ReactNode }) => <td className="border-b border-line py-1.5 pr-4">{children}</td>,
};
