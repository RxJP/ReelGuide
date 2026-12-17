import Link from 'next/link';

export function AppFooter() {
  return (
    <footer className="border-t border-light-outline-variant bg-light-surface-container-low mt-8 no-print">
      <div className="max-w-[1360px] mx-auto px-4 md:px-8 py-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-headline font-bold text-xl text-light-on-surface">
            Reel<span className="italic font-semibold">Guide</span>
          </span>
          <span className="font-body text-[15px] text-light-on-surface-variant">
            — Narrated videos, turned into readable craft.
          </span>
        </div>
        <div className="flex items-center gap-6 font-label text-sm font-semibold text-light-on-surface-variant">
          <Link href="/" className="hover:text-light-on-surface whitespace-nowrap">
            Explore
          </Link>
          <Link
            href="/my-guides"
            className="hover:text-light-on-surface whitespace-nowrap"
          >
            My Guides
          </Link>
          <Link
            href="/upload"
            className="hover:text-light-on-surface whitespace-nowrap"
          >
            Upload Video
          </Link>
        </div>
      </div>
    </footer>
  );
}
