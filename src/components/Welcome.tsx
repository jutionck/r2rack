import { openUrl } from "@tauri-apps/plugin-opener";
import { ArrowUpRight, Database, Plus } from "lucide-react";
import { AccountDot, Button } from "./ui";

const TOKEN_DOCS = "https://developers.cloudflare.com/r2/api/tokens/";

const STEPS = [
  {
    title: "Buat API token R2",
    body: 'Di dashboard Cloudflare buka R2 → Manage R2 API Tokens. Izin "Admin Read" cukup untuk melihat semua bucket',
  },
  {
    title: "Tambahkan akun di r2rack",
    body: "Isi Account ID, Access Key ID dan Secret Access Key, lalu klik Tes koneksi",
  },
  {
    title: "Jelajahi dan download",
    body: "Buka bucket di Browser, lalu download file, folder utuh, atau ZIP sekaligus",
  },
];

/** First-run screen, shown on the Dashboard while there are no accounts. */
export default function Welcome({ onAddAccount }: { onAddAccount: () => void }) {
  return (
    <div className="card animate-enter mx-auto grid max-w-5xl overflow-hidden lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="p-8 lg:p-10">
        <p className="text-xs font-medium text-brand-ink">Selamat datang di r2rack</p>
        <h2 className="mt-2 text-lg font-medium text-balance">
          Kelola banyak akun Cloudflare R2 dari satu aplikasi, tanpa login ke dashboard
        </h2>
        <p className="mt-2 max-w-xl text-sm text-fg-2">
          Lihat isi bucket dari semua akun di satu tempat, preview file, lalu download yang kamu butuhkan.
        </p>

        <ol className="mt-8 space-y-5">
          {STEPS.map((s, i) => (
            <li key={s.title} className="flex gap-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-raised font-mono text-xs text-fg-2 ring-1 ring-line">
                {i + 1}
              </span>
              <div>
                <p className="text-sm font-medium">{s.title}</p>
                <p className="mt-0.5 text-sm text-fg-2">{s.body}</p>
              </div>
            </li>
          ))}
        </ol>

        <div className="mt-8 flex flex-wrap items-center gap-2">
          <Button variant="primary" icon={<Plus size={16} />} onClick={onAddAccount}>
            Tambah akun pertama
          </Button>
          <Button variant="ghost" icon={<ArrowUpRight size={16} />} onClick={() => openUrl(TOKEN_DOCS)}>
            Cara membuat API token
          </Button>
        </div>
      </div>

      <Rack />
    </div>
  );
}

/** Illustration: accounts as labelled shelves, each holding its buckets. Decorative. */
function Rack() {
  const shelves = [
    { name: "Pribadi", color: "#2563eb", buckets: ["foto", "dokumen"] },
    { name: "Kantor", color: "#f6821f", buckets: ["arsip-2026", "laporan", "backup"] },
    { name: "Klien A", color: "#16a34a", buckets: ["media"] },
  ];
  return (
    <div aria-hidden className="hidden flex-col justify-center gap-3 border-l border-line bg-sunken p-8 lg:flex">
      {shelves.map((s) => (
        <div key={s.name} className="rounded-lg bg-surface p-3 ring-1 ring-line">
          <div className="flex items-center gap-2 text-xs font-medium">
            <AccountDot color={s.color} />
            {s.name}
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {s.buckets.map((b) => (
              <span
                key={b}
                className="flex items-center gap-1 rounded-md bg-raised px-1.5 py-0.5 font-mono text-xs text-fg-2"
              >
                <Database size={12} className="text-fg-3" />
                {b}
              </span>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
