import Link from 'next/link';

/** Text wordmark shared by the portal header and the match-centre header. */
export function BrandLogo() {
  return (
    <Link href="/" className="inline-flex shrink-0 items-center gap-2" aria-label="Krikbuzz home">
      <span className="grid h-8 w-8 place-items-center rounded-md bg-brand text-[15px] font-black leading-none text-white">
        K
      </span>
      <span className="text-[19px] font-black leading-none tracking-tight text-ink">
        krikbuzz<span className="text-brand">.</span>
      </span>
    </Link>
  );
}
