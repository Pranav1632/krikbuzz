export default function Loading() {
  return (
    <div className="min-h-dvh bg-paper">
      <div className="border-b border-line bg-white">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between px-4 sm:px-6">
          <div className="flex items-center gap-2">
            <div className="h-8 w-8 animate-pulse rounded-md bg-slate-100" />
            <div className="h-4 w-28 animate-pulse rounded bg-slate-100" />
          </div>
          <div className="h-8 w-24 animate-pulse rounded-md bg-slate-100" />
        </div>
      </div>

      <main className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6">
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="space-y-4">
            <div className="h-7 w-40 animate-pulse rounded bg-slate-200" />
            <div className="rounded-lg border border-line bg-white p-4 shadow-sm">
              {[0, 1, 2].map((i) => (
                <div key={i} className="space-y-2 border-b border-line py-4 last:border-0">
                  <div className="h-2.5 w-44 animate-pulse rounded bg-slate-100" />
                  <div className="h-3.5 w-64 animate-pulse rounded bg-slate-200" />
                  <div className="h-3.5 w-52 animate-pulse rounded bg-slate-200" />
                  <div className="h-2.5 w-72 animate-pulse rounded bg-slate-100" />
                </div>
              ))}
            </div>
          </div>
          <div className="space-y-4">
            <div className="h-56 animate-pulse rounded-lg border border-line bg-white" />
            <div className="h-72 animate-pulse rounded-lg border border-line bg-white" />
          </div>
        </div>
        <p className="mt-6 text-center text-xs text-slate-400">Loading Krikbuzz…</p>
      </main>
    </div>
  );
}
