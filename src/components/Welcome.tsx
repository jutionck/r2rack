import { openUrl } from "@tauri-apps/plugin-opener";
import { ArrowUpRight, Database, Plus } from "lucide-react";
import { AccountDot, Button } from "./ui";

const TOKEN_DOCS = "https://developers.cloudflare.com/r2/api/tokens/";

const STEPS = [
  {
    title: "Create an R2 API token",
    body: 'In the Cloudflare dashboard open R2 → Manage R2 API Tokens. "Admin Read" is enough to see every bucket',
  },
  {
    title: "Add the account to r2rack",
    body: "Enter the Account ID, Access Key ID and Secret Access Key, then click Test connection",
  },
  {
    title: "Browse and download",
    body: "Open a bucket in Browser, then download single files, whole folders, or a ZIP",
  },
];

/** First-run screen, shown on the Dashboard while there are no accounts. */
export default function Welcome({ onAddAccount }: { onAddAccount: () => void }) {
  return (
    <div className="card animate-enter mx-auto grid max-w-5xl overflow-hidden lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="p-8 lg:p-10">
        <p className="text-xs font-medium text-brand-ink">Welcome to r2rack</p>
        <h2 className="mt-2 text-lg font-medium text-balance">
          Manage many Cloudflare R2 accounts from one app, without logging in to the dashboard
        </h2>
        <p className="mt-2 max-w-xl text-sm text-fg-2">
          See the buckets of every account in one place, preview files, and download what you need.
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
            Add your first account
          </Button>
          <Button variant="ghost" icon={<ArrowUpRight size={16} />} onClick={() => openUrl(TOKEN_DOCS)}>
            How to create an API token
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
    { name: "Personal", color: "#2563eb", buckets: ["photos", "documents"] },
    { name: "Work", color: "#f6821f", buckets: ["archive-2026", "reports", "backup"] },
    { name: "Client A", color: "#16a34a", buckets: ["media"] },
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
