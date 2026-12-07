import type { ReactNode } from "react";

/**
 * Window toolbar for a page: 52px, level with the macOS traffic lights (the title bar
 * is an overlay), and draggable. Title plus actions only — no taglines.
 */
export default function PageHeader({ title, actions }: { title: string; actions?: ReactNode }) {
  return (
    <header
      data-tauri-drag-region
      className="flex h-13 shrink-0 items-center justify-between gap-4 border-b border-line bg-canvas px-6"
    >
      <h1 data-tauri-drag-region className="min-w-0 truncate text-base font-semibold">
        {title}
      </h1>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </header>
  );
}
