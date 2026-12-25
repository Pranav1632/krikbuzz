export default function Loading() {
  return (
    <div className="min-h-dvh">
      <div className="border-b border-white/5 bg-[#05070d]/85">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 animate-pulse rounded-xl bg-white/10" />
            <div className="space-y-1.5">
              <div className="h-3.5 w-28 animate-pulse rounded bg-white/10" />
              <div className="h-2.5 w-36 animate-pulse rounded bg-white/5" />
            </div>
          </div>
          <div className="h-7 w-24 animate-pulse rounded-full bg-white/10" />
        </div>
      </div>

      <main className="mx-auto w-full max-w-6xl px-3 pt-4 sm:px-6 sm:pt-6">
        <div className="h-72 animate-pulse rounded-3xl border border-white/10 bg-white/[0.04] sm:h-80" />
        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-12 lg:gap-5">
          <div className="space-y-4 lg:col-span-5 lg:order-2">
            <div className="h-56 animate-pulse rounded-3xl border border-white/10 bg-white/[0.03]" />
            <div className="h-64 animate-pulse rounded-3xl border border-white/10 bg-white/[0.03]" />
          </div>
          <div className="space-y-4 lg:col-span-7 lg:order-1">
            <div className="h-96 animate-pulse rounded-3xl border border-white/10 bg-white/[0.03]" />
          </div>
        </div>
        <p className="mt-6 text-center text-xs text-slate-500">Loading the live match centre…</p>
      </main>
    </div>
  );
}
