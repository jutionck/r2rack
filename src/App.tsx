import { Navigate, Route, Routes, useLocation } from "react-router";
import Sidebar from "./components/Sidebar";
import NetworkBanner from "./components/NetworkBanner";
import UpdateBanner from "./components/UpdateBanner";
import Dashboard from "./pages/Dashboard";
import Browser from "./pages/Browser";
import Transfers from "./pages/Transfers";
import Migrate from "./pages/Migrate";
import Accounts from "./pages/Accounts";
import About from "./pages/About";

export default function App() {
  const { pathname } = useLocation();
  return (
    <div className="flex h-full">
      <Sidebar />
      <main className="flex min-w-0 flex-1 flex-col bg-canvas">
        <NetworkBanner />
        <UpdateBanner />
        {/* One short fade per page change; nothing else animates on load. */}
        <div key={pathname} className="animate-fade min-h-0 flex-1 overflow-auto">
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/browser" element={<Browser />} />
            <Route path="/transfers" element={<Transfers />} />
            <Route path="/migrate" element={<Migrate />} />
            <Route path="/accounts" element={<Accounts />} />
            <Route path="/about" element={<About />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </div>
      </main>
    </div>
  );
}
