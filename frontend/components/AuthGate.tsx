'use client';

import { useEffect, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth';

interface AuthGateProps {
  children: ReactNode;
  label?: string;
}

/**
 * In local mode every route is open. In Cognito mode, unauthenticated visitors
 * are redirected to /signin with a `next` return path.
 */
export function AuthGate({ children, label = 'this page' }: AuthGateProps) {
  const { mode, status } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (mode !== 'cognito' || status !== 'unauthenticated') return;
    const next = encodeURIComponent(pathname || '/');
    router.replace(`/signin?next=${next}`);
  }, [mode, status, pathname, router]);

  if (mode === 'local' || status === 'authenticated') {
    return <>{children}</>;
  }

  if (status === 'loading') {
    return (
      <main
        role="status"
        aria-label="Checking your session"
        className="flex-1 max-w-[1360px] w-full mx-auto px-4 md:px-8 py-16"
      >
        <div className="animate-pulse flex flex-col gap-6">
          <div className="h-10 w-64 bg-light-surface-container rounded-sm" />
          <div className="h-40 w-full bg-light-surface-container-low border border-light-outline-variant rounded-lg" />
        </div>
      </main>
    );
  }

  return (
    <main className="flex-1 flex items-center justify-center px-4 py-16">
      <div className="max-w-md w-full rounded-lg border border-light-outline-variant bg-light-surface-container-low p-8 text-center">
        <h1 className="font-headline font-bold text-2xl text-light-on-surface">
          Sign in required
        </h1>
        <p className="mt-2 text-sm text-light-on-surface-variant leading-relaxed">
          You need to sign in to open {label}. Redirecting you to sign in…
        </p>
        <Link
          href="/signin"
          className="mt-5 inline-flex items-center justify-center px-4 py-2 rounded-sm bg-light-accent-orange text-light-on-accent-orange border border-light-primary font-label text-sm font-semibold"
        >
          Go to Sign in
        </Link>
      </div>
    </main>
  );
}
