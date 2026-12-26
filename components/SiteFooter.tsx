import Link from 'next/link';

export function SiteFooter() {
  return (
    <footer className="mt-12 border-t border-line bg-white">
      <div className="mx-auto grid w-full max-w-7xl gap-7 px-4 py-8 text-xs leading-relaxed text-slate-500 sm:px-6 md:grid-cols-3">
        <div>
          <p className="text-[15px] font-black tracking-tight text-ink">
            krikbuzz<span className="text-brand">.</span>
          </p>
          <p className="mt-2 max-w-xs">
            Live cricket scores, cricket news and an interactive match centre with predictions, fan chat
            and a grounded match assistant.
          </p>
        </div>
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-slate-700">Explore</p>
          <ul className="mt-2 space-y-1.5">
            <li>
              <Link href="/#live-scores" className="hover:text-brand">
                Live scores
              </Link>
            </li>
            <li>
              <Link href="/#news" className="hover:text-brand">
                Cricket news
              </Link>
            </li>
            <li>
              <Link href="/match/demo" className="hover:text-brand">
                Match centre (demo)
              </Link>
            </li>
            <li>
              <a href="/api/health" className="hover:text-brand">
                Service status
              </a>
            </li>
          </ul>
        </div>
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-slate-700">Data &amp; credits</p>
          <p className="mt-2">
            Live scores and headlines are sourced from Cricbuzz and ESPNcricinfo; every headline links to
            the original story. The demo match is simulated by Krikbuzz.
          </p>
        </div>
      </div>
      <div className="border-t border-line py-4 text-center text-[11px] text-slate-400">
        Krikbuzz · real-time cricket match centre
      </div>
    </footer>
  );
}
