// Shared primitives. Pages compose these instead of re-typing class strings.
// Rules live in docs/DESIGN.md.
import {
  Children,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Check, ChevronsUpDown, CircleAlert, CircleCheck, Info, Loader2, X } from "lucide-react";
import { platform } from "../lib/native";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

// ---------------------------------------------------------------------------
// Buttons
// ---------------------------------------------------------------------------

type Variant = "primary" | "secondary" | "ghost" | "danger";

const VARIANT: Record<Variant, string> = {
  primary: "bg-fg text-surface hover:bg-fg/85",
  secondary: "bg-surface text-fg border border-line-strong hover:bg-raised",
  ghost: "text-fg-2 hover:bg-raised hover:text-fg",
  danger: "bg-danger text-white hover:bg-danger-ink",
};

export function Button({
  variant = "secondary",
  size = "md",
  loading,
  icon,
  className,
  children,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  size?: "sm" | "md";
  loading?: boolean;
  icon?: ReactNode;
}) {
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      className={cx(
        "inline-flex shrink-0 items-center justify-center gap-1.5 font-medium whitespace-nowrap",
        "transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.98]",
        "disabled:pointer-events-none disabled:opacity-50",
        size === "md" ? "h-control rounded-md px-3 text-sm" : "h-6 rounded-md px-2 text-xs",
        VARIANT[variant],
        className,
      )}
    >
      {loading ? <Loader2 size={size === "md" ? 16 : 14} className="animate-spin" /> : icon}
      {children}
    </button>
  );
}

/**
 * The buttons that close a dialog. Write them Cancel first and the main action
 * last; Windows shows the main action first, so they are flipped there.
 */
export function DialogActions({ className, children }: { className?: string; children: ReactNode }) {
  const items = Children.toArray(children);
  return (
    <div className={cx("flex shrink-0 justify-end gap-2", className)}>
      {platform === "windows" ? items.reverse() : items}
    </div>
  );
}

export function IconButton({
  label,
  size = "md",
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; size?: "sm" | "md" }) {
  return (
    <button
      {...rest}
      title={label}
      aria-label={label}
      className={cx(
        "inline-flex shrink-0 items-center justify-center text-fg-3 transition-colors duration-150 ease-out",
        "hover:bg-raised hover:text-fg disabled:pointer-events-none disabled:opacity-40",
        size === "md" ? "h-control w-control rounded-md" : "h-6 w-6 rounded-md",
        className,
      )}
    >
      {children}
    </button>
  );
}

// ---------------------------------------------------------------------------
// Signature: account color dot
// ---------------------------------------------------------------------------

export function AccountDot({ color, className }: { color: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={cx("inline-block h-2 w-2 shrink-0 rounded-full ring-1 ring-black/10 ring-inset", className)}
      style={{ backgroundColor: color }}
    />
  );
}

/** Larger account mark: initials on a tint of the account color. Used where an
 *  account is the subject (Dashboard cards, Accounts list); the dot is used inline. */
export function AccountAvatar({ name, color, className }: { name: string; color: string; className?: string }) {
  const initials =
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]!.toUpperCase())
      .join("") || "?";
  return (
    <span
      aria-hidden
      className={cx(
        "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-xs font-semibold ring-1 ring-black/5 ring-inset",
        className,
      )}
      style={{ backgroundColor: `${color}1f`, color }}
    >
      {initials}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Feedback
// ---------------------------------------------------------------------------

type Tone = "info" | "ok" | "error";

const TONE: Record<Tone, { box: string; icon: typeof Info }> = {
  info: { box: "bg-raised text-fg-2", icon: Info },
  ok: { box: "bg-ok-soft text-ok-ink", icon: CircleCheck },
  error: { box: "bg-danger-soft text-danger-ink", icon: CircleAlert },
};

/** Inline message. Multi-line text keeps its line breaks. */
export function Notice({
  tone = "info",
  children,
  onClose,
  action,
  className,
}: {
  tone?: Tone;
  children: ReactNode;
  onClose?: () => void;
  action?: ReactNode;
  className?: string;
}) {
  const { box, icon: Icon } = TONE[tone];
  return (
    <div className={cx("flex items-start gap-2 rounded-lg px-3 py-2 text-xs", box, className)} role="status">
      <Icon size={14} className="mt-px shrink-0" />
      <div className="min-w-0 flex-1 whitespace-pre-line">{children}</div>
      {action}
      {onClose && (
        <button onClick={onClose} aria-label="Close" className="-my-0.5 shrink-0 rounded opacity-60 hover:opacity-100">
          <X size={14} />
        </button>
      )}
    </div>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-fg-3">
      <Loader2 size={16} className="animate-spin" />
      {label}
    </span>
  );
}

/** Determinate bar (value 0..1) or indeterminate sweep. Animates transform, not width. */
export function ProgressBar({
  value,
  tone = "brand",
  indeterminate,
  className,
}: {
  value?: number;
  tone?: "brand" | "ok" | "danger" | "idle";
  indeterminate?: boolean;
  className?: string;
}) {
  const fill = { brand: "bg-brand", ok: "bg-ok", danger: "bg-danger", idle: "bg-fg-3/40" }[tone];
  return (
    <div className={cx("h-1 overflow-hidden rounded-full bg-raised", className)} role="progressbar">
      {indeterminate ? (
        <div className={cx("animate-sweep h-full w-2/5 rounded-full", fill)} />
      ) : (
        <div
          className={cx("h-full w-full origin-left rounded-full transition-transform duration-300 ease-out", fill)}
          style={{ transform: `scaleX(${Math.max(0, Math.min(1, value ?? 0))})` }}
        />
      )}
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-line-strong px-6 py-12 text-center">
      <p className="text-base font-medium text-fg">{title}</p>
      {children && <div className="mx-auto mt-1 max-w-md text-sm text-fg-2">{children}</div>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Forms
// ---------------------------------------------------------------------------

/** Content width shared by every page except the Browser: full width, capped on very wide windows. */
export const pageWidth = "w-full max-w-6xl";

export const inputClass =
  "h-control w-full rounded-md border border-line-strong bg-surface px-2.5 text-sm text-fg outline-none select-text " +
  "placeholder:text-fg-3 transition-[border-color,box-shadow] duration-150 ease-out " +
  "focus:border-brand-ink focus:ring-3 focus:ring-brand/20";

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="text-xs font-medium text-fg-2">{label}</span>
      <div className="mt-1">{children}</div>
      {hint && <p className="mt-1 text-xs text-fg-3">{hint}</p>}
    </label>
  );
}

export interface SelectOption {
  value: string;
  label: string;
  /** Shown before the label, e.g. an account dot. */
  leading?: ReactNode;
}

/**
 * Dropdown styled like the app's menus (the native `<select>` popup ignores the theme).
 * Arrow keys, Home/End, Enter and Escape work; the list scrolls past 8 options.
 */
export function Select({
  value,
  options,
  onChange,
  placeholder = "Choose",
  disabled,
  className,
  ...aria
}: {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const current = options.find((o) => o.value === value);

  useEffect(() => {
    if (open) list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  function show() {
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  }
  function pick(i: number) {
    const o = options[i];
    if (o) onChange(o.value);
    setOpen(false);
    button.current?.focus();
  }
  function onKey(e: KeyboardEvent) {
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
        e.preventDefault();
        show();
      }
      return;
    }
    const last = options.length - 1;
    const move: Record<string, () => void> = {
      ArrowDown: () => setActive((a) => Math.min(last, a + 1)),
      ArrowUp: () => setActive((a) => Math.max(0, a - 1)),
      Home: () => setActive(0),
      End: () => setActive(last),
      Enter: () => pick(active),
      " ": () => pick(active),
      Escape: () => setOpen(false),
      Tab: () => setOpen(false),
    };
    if (move[e.key]) {
      if (e.key !== "Tab") e.preventDefault();
      move[e.key]();
    }
  }

  return (
    <div className={cx("relative", className)}>
      <button
        ref={button}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        {...aria}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKey}
        className={cx(inputClass, "flex items-center gap-2 text-left disabled:opacity-50")}
      >
        {current?.leading}
        <span className={cx("min-w-0 flex-1 truncate", !current && "text-fg-3")}>{current?.label ?? placeholder}</span>
        <ChevronsUpDown size={14} className="shrink-0 text-fg-3" />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <ul
            ref={list}
            role="listbox"
            className="animate-enter absolute inset-x-0 z-50 mt-1 max-h-64 overflow-auto rounded-xl bg-surface p-1 shadow-[0_8px_24px_rgba(0,0,0,0.08)] ring-1 ring-line"
          >
            {options.length === 0 && <li className="px-2 py-1.5 text-sm text-fg-3">Nothing to choose</li>}
            {options.map((o, i) => (
              <li
                key={o.value}
                role="option"
                aria-selected={o.value === value}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(i)}
                className={cx(
                  "flex h-control items-center gap-2 rounded-md px-2 text-sm",
                  i === active && "bg-raised",
                )}
              >
                {o.leading}
                <span className="min-w-0 flex-1 truncate">{o.label}</span>
                {o.value === value && <Check size={14} className="shrink-0 text-fg-2" />}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export { cx };
