'use client';

import { useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { LogOut, Plus, UserRound } from 'lucide-react';
import { signOut, useAuth } from '@/lib/auth';

export function AppHeader() {
  const pathname = usePathname();
  const router = useRouter();
  const auth = useAuth();
  const [signingOut, setSigningOut] = useState(false);
  const isExplore = pathname === '/';
  const isMyGuides = pathname.startsWith('/my-guides');
  const isUpload = pathname.startsWith('/upload');
  const isSignIn = pathname.startsWith('/signin');
  const isSignUp = pathname.startsWith('/signup');
  const user = auth.user;

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await signOut();
      router.push('/');
      router.refresh();
    } finally {
      setSigningOut(false);
    }
  };

  const accountChip =
    auth.mode === 'local' && user ? (
      <Link
        href="/my-guides"
        aria-label={`Account profile ${user.displayName} (${user.userId})`}
        title={`Local dev user ${user.userId}`}
        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-sm bg-light-surface-container-low border border-light-outline-variant hover:border-light-primary transition-colors duration-150 whitespace-nowrap shrink-0"
      >
        <span className="w-6 h-6 rounded-sm bg-light-accent-burgundy text-light-on-accent-burgundy font-label text-xs font-semibold flex items-center justify-center">
          {user.initials}
        </span>
        <span className="hidden sm:inline font-label text-xs font-semibold text-light-on-surface">
          {user.displayName.split(' ')[0]}
        </span>
      </Link>
    ) : auth.status === 'loading' ? (
      <span
        aria-label="Checking sign-in status"
        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-sm bg-light-surface-container-low border border-light-outline-variant shrink-0"
      >
        <span className="w-6 h-6 rounded-sm bg-light-surface-container animate-pulse" />
        <span className="hidden sm:inline-block h-3 w-10 rounded-sm bg-light-surface-container animate-pulse" />
      </span>
    ) : auth.status === 'authenticated' && user ? (
      <details className="relative shrink-0">
        <summary
          aria-label={`Account menu for ${user.displayName}${user.email ? ` (${user.email})` : ` (${user.userId})`}`}
          title={`Signed in as ${user.email || user.userId}`}
          className="list-none [&::-webkit-details-marker]:hidden inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-sm bg-light-surface-container-low border border-light-outline-variant hover:border-light-primary transition-colors duration-150 whitespace-nowrap cursor-pointer select-none"
        >
          <span className="w-6 h-6 rounded-sm bg-light-accent-burgundy text-light-on-accent-burgundy font-label text-xs font-semibold flex items-center justify-center">
            {user.initials}
          </span>
          <span className="hidden sm:inline font-label text-xs font-semibold text-light-on-surface">
            {user.displayName.split(' ')[0]}
          </span>
        </summary>
        <div className="absolute right-0 mt-1.5 w-60 rounded-sm border border-light-outline-variant bg-light-surface shadow-lg p-2 z-50">
          <div className="px-2 py-1.5">
            <p className="font-label text-xs font-semibold text-light-on-surface truncate">
              {user.displayName}
            </p>
            <p className="text-xs text-light-on-surface-variant truncate">
              {user.email || user.userId}
            </p>
          </div>
          <div className="my-1 border-t border-light-outline-variant" />
          <Link
            href="/my-guides"
            className="block px-2 py-1.5 rounded-sm font-label text-xs font-semibold text-light-on-surface hover:bg-light-surface-container-low"
          >
            My Guides
          </Link>
          <button
            type="button"
            onClick={handleSignOut}
            disabled={signingOut}
            className="mt-0.5 w-full flex items-center gap-1.5 px-2 py-1.5 rounded-sm text-left font-label text-xs font-semibold text-light-accent-burgundy hover:bg-light-surface-container-low disabled:opacity-60"
          >
            <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
            {signingOut ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      </details>
    ) : (
      <div className="flex items-center gap-2 shrink-0">
        <Link
          href={isSignIn ? '/signin' : `/signin?next=${encodeURIComponent(pathname || '/')}`}
          aria-current={isSignIn ? 'page' : undefined}
          className="inline-flex items-center gap-1.5 px-2 sm:px-3 py-1.5 rounded-sm bg-light-surface-container-low border border-light-outline-variant hover:border-light-primary transition-colors duration-150 whitespace-nowrap font-label text-xs font-semibold text-light-on-surface"
        >
          <UserRound className="w-4 h-4" aria-hidden="true" />
          <span className="hidden sm:inline">Sign in</span>
        </Link>
        <Link
          href="/signup"
          aria-current={isSignUp ? 'page' : undefined}
          className="inline-flex items-center px-3 py-1.5 rounded-sm bg-light-primary text-light-on-primary border border-light-primary hover:bg-light-accent-burgundy transition-colors duration-150 whitespace-nowrap font-label text-xs font-semibold"
        >
          Sign up
        </Link>
      </div>
    );

  return (
    <header className="sticky top-0 z-30 bg-light-surface border-b border-light-outline-variant no-print">
      <div className="max-w-[1360px] mx-auto px-4 md:px-8 h-16 flex items-center justify-between gap-4 md:gap-8">
        <Link
          href="/"
          className="flex items-center gap-2 group whitespace-nowrap shrink-0"
        >
          <span className="inline-flex items-center justify-center w-8 h-8 rounded-sm bg-light-primary text-light-on-primary font-headline font-bold text-base border border-light-primary">
            RG
          </span>
          <span className="font-headline font-bold text-xl tracking-tight text-light-on-surface">
            Reel<span className="italic font-semibold">Guide</span>
          </span>
        </Link>

        <nav
          aria-label="Primary"
          className="hidden md:flex items-center gap-8"
        >
          <Link
            href="/"
            aria-current={isExplore ? 'page' : undefined}
            className={`font-label text-sm font-semibold py-1 whitespace-nowrap shrink-0 transition-colors duration-150 ${
              isExplore
                ? 'text-light-on-surface border-b-2 border-light-accent-orange'
                : 'text-light-on-surface-variant hover:text-light-on-surface'
            }`}
          >
            Explore
          </Link>
          <Link
            href="/my-guides"
            aria-current={isMyGuides ? 'page' : undefined}
            className={`font-label text-sm font-semibold py-1 whitespace-nowrap shrink-0 transition-colors duration-150 ${
              isMyGuides
                ? 'text-light-on-surface border-b-2 border-light-accent-orange'
                : 'text-light-on-surface-variant hover:text-light-on-surface'
            }`}
          >
            My Guides
          </Link>
        </nav>

        <div className="flex items-center gap-2 md:gap-4 shrink-0">
          <Link
            href="/my-guides"
            className="md:hidden font-label text-xs font-semibold text-light-on-surface-variant hover:text-light-on-surface px-2 py-1.5 whitespace-nowrap shrink-0"
          >
            My Guides
          </Link>
          <Link
            href="/upload"
            aria-current={isUpload ? 'page' : undefined}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-sm bg-light-accent-orange text-light-on-accent-orange border border-light-primary hover:bg-light-surface-butter hover:text-light-on-surface-butter transition-colors duration-150 whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span className="hidden sm:inline font-label text-sm font-semibold">Upload Video</span>
          </Link>
          {accountChip}
        </div>
      </div>
    </header>
  );
}
