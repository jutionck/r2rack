import { NavLink } from "react-router";
import { isFinished, useTransfers } from "../lib/transfers";
import { ArrowDownUp, FolderTree, KeyRound, LayoutDashboard } from "lucide-react";

const items = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard },
  { to: "/browser", label: "Browser", icon: FolderTree },
  { to: "/transfers", label: "Transfers", icon: ArrowDownUp },
  { to: "/accounts", label: "Akun", icon: KeyRound },
];

export default function Sidebar() {
  const activeTransfers = useTransfers().filter((j) => !isFinished(j)).length;
  return (
    <aside className="flex w-52 shrink-0 flex-col border-r border-neutral-200 bg-white">
      <div className="px-4 py-5">
        <span className="text-[15px] font-semibold">
          r2<span className="text-brand">desk</span>
        </span>
      </div>
      <nav className="flex flex-col gap-0.5 px-2">
        {items.map(({ to, label, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            end={to === "/"}
            className={({ isActive }) =>
              `flex items-center gap-2.5 rounded-md px-3 py-2 text-sm ${
                isActive
                  ? "bg-neutral-100 font-medium text-neutral-900"
                  : "text-neutral-600 hover:bg-neutral-50"
              }`
            }
          >
            <Icon size={16} strokeWidth={1.75} />
            {label}
            {to === "/transfers" && activeTransfers > 0 && (
              <span className="ml-auto rounded-full bg-brand px-1.5 text-[11px] font-medium text-white tabular-nums">
                {activeTransfers}
              </span>
            )}
          </NavLink>
        ))}
      </nav>
    </aside>
  );
}
