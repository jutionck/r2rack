const UNITS = ["B", "KB", "MB", "GB", "TB"];

export function formatBytes(n: number): string {
  if (n < 1024) return `${Math.round(n)} B`;
  let i = 0;
  let v = n;
  // Round before choosing the unit, so 1023.6 KB shows as 1.0 MB rather than "1,024 KB".
  while (Math.round(v) >= 1024 && i < UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  return `${(v < 10 ? oneDecimal : noDecimal).format(v)} ${UNITS[i]}`;
}

// One number format everywhere (en-US): "2.2 GB" next to "1,240 files".
const oneDecimal = new Intl.NumberFormat("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const noDecimal = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** "1 file", "1,240 files". Pass `plural` for irregular nouns. */
export function count(n: number, singular: string, plural = `${singular}s`): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? singular : plural}`;
}

const dateFmt = new Intl.DateTimeFormat("en-US", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  hourCycle: "h23", // "16:35" fits the Modified column; "04:35 PM" does not
  minute: "2-digit",
});

export function formatDate(ms: number | null): string {
  return ms == null ? "—" : dateFmt.format(new Date(ms));
}
