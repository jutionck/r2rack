import { useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button, cx } from "./ui";

export interface MenuAction {
  icon: React.ReactNode;
  title: string;
  description: string;
  onClick: () => void;
}

/** A toolbar button that opens a menu of actions with one-line descriptions. */
export default function ActionMenu({
  label,
  icon,
  badge = 0,
  compact = false,
  busy,
  items,
}: {
  label: string;
  icon: React.ReactNode;
  /** Shown next to the icon when the label is hidden (narrow toolbar). */
  badge?: number;
  /** Keep the label hidden until the list is wide, so the path has room. */
  compact?: boolean;
  busy: boolean;
  items: MenuAction[];
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <div className="relative shrink-0">
      <Button
        onClick={() => setOpen((o) => !o)}
        loading={busy}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        icon={icon}
        className={compact ? "px-2 @4xl:px-3" : "px-2 @2xl:px-3"}
      >
        {/* Narrow: icon (+ count). Wide: full label. */}
        <span className={compact ? "hidden @4xl:inline" : "hidden @2xl:inline"}>{label}</span>
        {badge > 0 && (
          <span className={cx("font-mono text-xs tabular-nums", compact ? "@4xl:hidden" : "@2xl:hidden")}>{badge}</span>
        )}
        <ChevronDown size={14} className="text-fg-3" />
      </Button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div
            role="menu"
            className="animate-enter absolute right-0 z-50 mt-1 w-64 overflow-hidden rounded-xl bg-surface p-1 shadow-[0_8px_24px_rgba(0,0,0,0.08)] ring-1 ring-line"
          >
            {items.map((it) => (
              <MenuItem
                key={it.title}
                icon={it.icon}
                title={it.title}
                onClick={() => {
                  setOpen(false);
                  it.onClick();
                }}
              >
                {it.description}
              </MenuItem>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

export function MenuItem({
  icon,
  title,
  children,
  onClick,
}: {
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      role="menuitem"
      onClick={onClick}
      className="flex w-full gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors duration-150 ease-out hover:bg-raised"
    >
      <span className="mt-0.5 shrink-0 text-fg-3">{icon}</span>
      <span>
        <span className="block text-sm font-medium">{title}</span>
        <span className="block text-xs text-fg-3">{children}</span>
      </span>
    </button>
  );
}
