/** A period of days in local time; either end may be open. Dates are "YYYY-MM-DD". */
export interface DateRange {
  from: string | null;
  to: string | null;
  /** Name of the quick choice it came from, shown on the button. */
  label?: string;
}

const pad = (n: number) => String(n).padStart(2, "0");
export const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function day(offset: number) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return ymd(d);
}

export function presets(): DateRange[] {
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const lastStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const lastEnd = new Date(now.getFullYear(), now.getMonth(), 0);
  return [
    { label: "Today", from: day(0), to: day(0) },
    { label: "Yesterday", from: day(-1), to: day(-1) },
    { label: "Last 7 days", from: day(-6), to: day(0) },
    { label: "Last 30 days", from: day(-29), to: day(0) },
    { label: "This month", from: ymd(monthStart), to: day(0) },
    { label: "Last month", from: ymd(lastStart), to: ymd(lastEnd) },
  ];
}

const parse = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
};

/** True when `ms` falls inside the range (from 00:00 of `from` to the end of `to`). */
export function inRange(ms: number | null | undefined, r: DateRange | null): boolean {
  if (!r || (!r.from && !r.to)) return true;
  if (ms == null) return false;
  if (r.from && ms < parse(r.from).getTime()) return false;
  if (r.to) {
    const end = parse(r.to);
    end.setDate(end.getDate() + 1);
    if (ms >= end.getTime()) return false;
  }
  return true;
}

export const isActive = (r: DateRange | null): r is DateRange => !!r && !!(r.from || r.to);

const short = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const long = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });

/** "Last 7 days", "Dec 9, 2026", "Dec 1 – Dec 10", "From Dec 1", "Until Dec 10". */
export function describe(r: DateRange): string {
  if (r.label) return r.label;
  const thisYear = (s: string) => parse(s).getFullYear() === new Date().getFullYear();
  const fmt = (s: string, withYear = !thisYear(s)) => (withYear ? long : short).format(parse(s));
  if (r.from && r.to) {
    if (r.from === r.to) return fmt(r.from, true);
    return `${fmt(r.from)} – ${fmt(r.to)}`;
  }
  return r.from ? `From ${fmt(r.from)}` : `Until ${fmt(r.to!)}`;
}
