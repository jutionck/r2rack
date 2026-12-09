import { NavLink } from "react-router";
import { ArrowDownUp, FolderTree, Info, KeyRound, LayoutDashboard, Monitor, Moon, ShieldCheck, Sun, Truck } from "lucide-react";
import { setTheme, useTheme, type ThemePref } from "../lib/theme";
import { isMac } from "../lib/native";
import { useNetwork } from "../lib/network";
import { useActiveCount } from "../lib/transfers";

const items = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard },
  { to: "/browser", label: "Browser", icon: FolderTree },
  { to: "/transfers", label: "Transfers", icon: ArrowDownUp },
  { to: "/migrate", label: "Migrate", icon: Truck },
  { to: "/accounts", label: "Accounts", icon: KeyRound },
  { to: "/about", label: "About", icon: Info },
];

/** Logo mark: two shelves on an orange tile — buckets stacked on a rack. */
export function Mark({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 22 22" aria-hidden>
      <rect width="22" height="22" rx="6" fill="var(--color-brand)" />
      <rect x="5.5" y="6.5" width="11" height="3" rx="1" fill="var(--color-shell)" />
      <rect x="5.5" y="12.5" width="11" height="3" rx="1" fill="var(--color-shell)" opacity="0.55" />
    </svg>
  );
}

const THEMES: { value: ThemePref; label: string; icon: typeof Sun }[] = [
  { value: "system", label: "Match system", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
];

function ThemeSwitch() {
  const theme = useTheme();
  return (
    <div role="radiogroup" aria-label="Theme" className="flex rounded-lg bg-white/5 p-0.5">
      {THEMES.map(({ value, label, icon: Icon }) => {
        const on = theme === value;
        return (
          <button
            key={value}
            role="radio"
            aria-checked={on}
            title={label}
            aria-label={label}
            onClick={() => setTheme(value)}
            className={`flex h-6 flex-1 items-center justify-center rounded-md transition-colors duration-150 ease-out ${
              on ? "bg-shell-raised text-shell-fg shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]" : "text-shell-fg-3 hover:text-shell-fg"
            }`}
          >
            <Icon size={14} />
          </button>
        );
      })}
    </div>
  );
}

export default function Sidebar() {
  const activeTransfers = useActiveCount();
  const net = useNetwork();
  const netLabel = { online: "Online", offline: "Offline", unstable: "Unstable connection" }[net];
  const netDot = { online: "bg-ok", offline: "bg-danger", unstable: "bg-brand" }[net];

  return (
    <aside className="flex w-60 shrink-0 flex-col bg-shell text-shell-fg">
      {/* On macOS the traffic lights sit at the left of this row; the logo moves past them. */}
      <div
        data-tauri-drag-region
        className={`flex h-13 shrink-0 items-center gap-2 ${isMac ? "justify-end pr-5" : "px-5"}`}
      >
        <Mark />
        <span data-tauri-drag-region className="text-sm font-semibold">
          r2rack
        </span>
      </div>
      <nav className="mt-4 flex flex-col gap-1 px-3">
        {items.map(({ to, label, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            end={to === "/"}
            className={({ isActive }) =>
              `group flex h-8 items-center gap-2.5 rounded-md px-2 text-sm transition-colors duration-150 ease-out ${
                isActive
                  ? "bg-shell-raised font-medium text-shell-fg shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                  : "text-shell-fg-2 hover:bg-white/5 hover:text-shell-fg"
              }`
            }
          >
            {({ isActive }) => (
              <>
                <Icon size={16} className={`shrink-0 ${isActive ? "text-brand" : ""}`} />
                <span className="flex-1">{label}</span>
                {to === "/transfers" && activeTransfers > 0 && (
                  <span
                    className="rounded-md bg-brand/15 px-1.5 font-mono text-xs text-brand tabular-nums"
                    aria-label={`${activeTransfers} active`}
                  >
                    {activeTransfers}
                  </span>
                )}
              </>
            )}
          </NavLink>
        ))}
      </nav>

      <div className="mt-auto border-t border-shell-line px-5 pt-4 pb-5 text-xs">
        <div className="space-y-3">
          <p className="flex h-6 items-center gap-2 text-shell-fg-2" role="status">
            <span className="flex w-4 shrink-0 justify-center" aria-hidden>
              <span className={`h-1.5 w-1.5 rounded-full ${netDot}`} />
            </span>
            {netLabel}
          </p>
          <div className="flex items-center justify-between gap-3">
            <span className="text-shell-fg-3">Appearance</span>
            <div className="w-28 shrink-0">
              <ThemeSwitch />
            </div>
          </div>
        </div>
        <div className="mt-5 flex gap-2 leading-4 text-shell-fg-3">
          <ShieldCheck size={16} className="shrink-0" />
          <p>Credentials stay in this device's keychain. r2rack has no server; data goes straight to Cloudflare</p>
        </div>
      </div>
    </aside>
  );
}
