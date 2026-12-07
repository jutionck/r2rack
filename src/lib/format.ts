const UNITS = ["B", "KB", "MB", "GB", "TB"];

export function formatBytes(n: number): string {
  if (n < 1024) return `${Math.round(n)} B`;
  let i = 0;
  let v = n;
  // Round before choosing the unit, so 1023,6 KB shows as 1,0 MB rather than "1.024 KB".
  while (Math.round(v) >= 1024 && i < UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  return `${(v < 10 ? oneDecimal : noDecimal).format(v)} ${UNITS[i]}`;
}

// Indonesian format everywhere: "2,2 GB" next to "1.240 file", never "2.2 GB".
const oneDecimal = new Intl.NumberFormat("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const noDecimal = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 });

const dateFmt = new Intl.DateTimeFormat("id-ID", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

export function formatDate(ms: number | null): string {
  return ms == null ? "—" : dateFmt.format(new Date(ms));
}
