import { WifiOff } from "lucide-react";
import { useNetwork } from "../lib/network";

/** Full-width strip above the page while the connection is down or flaky. */
export default function NetworkBanner() {
  const net = useNetwork();
  if (net === "online") return null;
  const offline = net === "offline";
  return (
    <div
      role="alert"
      className={`animate-fade flex h-10 shrink-0 items-center gap-2 border-b px-8 text-xs ${
        offline ? "border-danger/20 bg-danger-soft text-danger-ink" : "border-brand/25 bg-brand-soft text-brand-ink"
      }`}
    >
      <WifiOff size={14} className="shrink-0" />
      <span className="shrink-0 font-medium whitespace-nowrap">{offline ? "No internet connection" : "Connection to R2 is unstable"}</span>
      <span className="min-w-0 truncate opacity-80">
        {offline
          ? "r2rack needs internet to reach R2. Running transfers will fail until the connection is back"
          : "Some requests failed or timed out. Transfers retry automatically; check your network if this keeps happening"}
      </span>
    </div>
  );
}
