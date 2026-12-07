import { Link } from "react-router";
import PageHeader from "../components/PageHeader";
import { useAccounts } from "../lib/useAccounts";

export default function Dashboard() {
  const { accounts, loading, error } = useAccounts();

  return (
    <>
      <PageHeader
        title="Dashboard"
        description="Semua akun R2 dan pemakaian storage di satu tempat."
      />
      <section className="p-8">
        {error && <p className="mb-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
        {loading ? null : accounts.length === 0 ? (
          <div className="rounded-lg border border-dashed border-neutral-300 p-10 text-center text-sm text-neutral-500">
            Belum ada akun.{" "}
            <Link to="/accounts" className="font-medium text-neutral-900 underline underline-offset-2">
              Tambah akun R2
            </Link>{" "}
            untuk mulai.
          </div>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-4">
            {accounts.map((a) => (
              <div key={a.id} className="rounded-lg border border-neutral-200 bg-white p-4">
                <div className="flex items-center gap-2">
                  <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: a.color }} />
                  <p className="truncate text-sm font-medium">{a.name}</p>
                </div>
                <p className="mt-1 truncate font-mono text-xs text-neutral-500">{a.accountId}</p>
                <p className="mt-4 text-xs text-neutral-400">Pemakaian storage tersedia di milestone 7.</p>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
