import { useState } from "react";
import { CalendarDays, Check, ChevronLeft, ChevronRight, X } from "lucide-react";
import { IconButton, cx } from "./ui";
import { describe, isActive, presets, ymd, type DateRange } from "../lib/dateFilter";

const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const monthName = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" });

/**
 * Toolbar button that limits the list to files modified in a period: quick
 * choices, or days picked on the calendar (one click = one day, a second click
 * = a range). Folders stay listed.
 */
export default function DateFilter({
  value,
  onChange,
}: {
  value: DateRange | null;
  onChange: (r: DateRange | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const active = isActive(value);

  return (
    <div className="relative">
      <div className="flex">
        <button
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-haspopup="dialog"
          title={active ? `Modified: ${describe(value)}` : "Filter by date modified"}
          className={cx(
            "flex h-control items-center gap-1.5 border px-2 text-sm whitespace-nowrap transition-colors duration-150 ease-out",
            active
              ? "rounded-l-md border-brand-ink/40 bg-brand-soft text-fg"
              : "rounded-md border-line-strong bg-surface text-fg-2 hover:bg-raised hover:text-fg",
          )}
        >
          <CalendarDays size={14} className={active ? "text-brand-ink" : "text-fg-3"} />
          {active ? (
            <span className="sr-only max-w-36 truncate @5xl:not-sr-only">{describe(value)}</span>
          ) : (
            <span className="sr-only">Date</span>
          )}
        </button>
        {active && (
          <button
            onClick={() => onChange(null)}
            aria-label="Clear date filter"
            className="flex h-control items-center rounded-r-md border border-l-0 border-brand-ink/40 bg-brand-soft px-1.5 text-fg-2 hover:text-fg"
          >
            <X size={14} />
          </button>
        )}
      </div>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <Panel value={value} onChange={onChange} onDone={() => setOpen(false)} />
        </>
      )}
    </div>
  );
}

function Panel({
  value,
  onChange,
  onDone,
}: {
  value: DateRange | null;
  onChange: (r: DateRange | null) => void;
  onDone: () => void;
}) {
  // The month shown: the one holding the range's end, else this month.
  const [month, setMonth] = useState(() => {
    const at = value?.to ?? value?.from;
    const d = at ? new Date(`${at}T00:00`) : new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  /** First day clicked, waiting for the second. */
  const [anchor, setAnchor] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const today = ymd(new Date());

  // While picking, show the range up to the hovered day.
  const [lo, hi] = anchor
    ? [anchor, hover ?? anchor].sort()
    : [value?.from ?? null, value?.to ?? value?.from ?? null];

  function pick(d: string) {
    if (!anchor) {
      setAnchor(d);
      onChange({ from: d, to: d });
      return;
    }
    const [from, to] = [anchor, d].sort();
    setAnchor(null);
    onChange({ from, to });
  }

  const first = month.getDay();
  const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const cells: (string | null)[] = [
    ...Array<null>(first).fill(null),
    ...Array.from({ length: days }, (_, i) => ymd(new Date(month.getFullYear(), month.getMonth(), i + 1))),
  ];
  const shift = (n: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1));

  return (
    <div
      role="dialog"
      aria-label="Filter by date modified"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onDone();
        }
      }}
      className="animate-enter absolute right-0 z-50 mt-1 flex rounded-xl bg-surface shadow-[0_8px_24px_rgba(0,0,0,0.08)] ring-1 ring-line"
    >
      <div className="w-36 border-r border-line p-1">
        <p className="px-2 pt-1.5 pb-1 text-xs text-fg-3">Modified</p>
        {presets().map((p) => (
          <button
            key={p.label}
            onClick={() => {
              setAnchor(null);
              onChange(p);
              onDone();
            }}
            className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-raised"
          >
            <span className="flex-1">{p.label}</span>
            {value?.label === p.label && <Check size={14} className="text-fg-2" />}
          </button>
        ))}
      </div>

      <div className="w-64 p-3">
        <div className="flex items-center justify-between">
          <IconButton size="sm" label="Previous month" onClick={() => shift(-1)}>
            <ChevronLeft size={14} />
          </IconButton>
          <span className="text-sm font-medium tabular-nums">{monthName.format(month)}</span>
          <IconButton size="sm" label="Next month" onClick={() => shift(1)}>
            <ChevronRight size={14} />
          </IconButton>
        </div>
        <div className="mt-2 grid grid-cols-7 text-center text-xs text-fg-3">
          {WEEKDAYS.map((w) => (
            <span key={w} className="flex h-7 items-center justify-center">
              {w}
            </span>
          ))}
        </div>
        <div className="grid grid-cols-7" onMouseLeave={() => setHover(null)}>
          {cells.map((d, i) => {
            if (!d) return <span key={`e${i}`} />;
            const inside = !!lo && !!hi && d >= lo && d <= hi;
            const edge = d === lo || d === hi;
            return (
              <div
                key={d}
                className={cx(
                  "flex h-8 items-center justify-center",
                  inside && "bg-brand-soft",
                  inside && d === lo && "rounded-l-md",
                  inside && d === hi && "rounded-r-md",
                )}
              >
                <button
                  onClick={() => pick(d)}
                  onMouseEnter={() => setHover(d)}
                  aria-pressed={inside}
                  aria-label={d}
                  className={cx(
                    "flex h-8 w-8 items-center justify-center rounded-md text-sm tabular-nums transition-colors duration-150 ease-out",
                    edge && inside
                      ? "bg-fg font-medium text-surface"
                      : d === today
                        ? "font-medium text-brand-ink hover:bg-raised"
                        : "text-fg hover:bg-raised",
                  )}
                >
                  {Number(d.slice(8))}
                </button>
              </div>
            );
          })}
        </div>
        <div className="mt-2 flex h-7 items-center justify-between border-t border-line pt-2 text-xs">
          <span className="text-fg-3">
            {anchor ? "Now pick the last day" : isActive(value) ? describe({ ...value, label: undefined }) : "Pick a day, or two for a range"}
          </span>
          {isActive(value) && (
            <button
              onClick={() => {
                setAnchor(null);
                onChange(null);
              }}
              className="font-medium text-brand-ink hover:underline"
            >
              Clear
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
