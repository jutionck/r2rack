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
      <span className="shrink-0 font-medium whitespace-nowrap">{offline ? "Tidak ada koneksi internet" : "Koneksi ke R2 tidak stabil"}</span>
      <span className="min-w-0 truncate opacity-80">
        {offline
          ? "r2rack butuh internet untuk mengakses R2. Transfer yang berjalan akan gagal sampai koneksi kembali"
          : "Beberapa permintaan gagal atau timeout. Transfer dicoba ulang otomatis, cek jaringan bila terus berulang"}
      </span>
    </div>
  );
}
