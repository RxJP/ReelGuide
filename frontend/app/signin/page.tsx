import { Suspense } from 'react';
import { AppFooter } from '@/components/AppFooter';
import { AppHeader } from '@/components/AppHeader';
import { SignInClient } from '@/components/SignInClient';

export default function SignInPage() {
  return (
    <>
      <AppHeader />
      <Suspense
        fallback={
          <main className="flex-1 flex items-center justify-center px-4 py-16">
            <div
              role="status"
              aria-label="Loading sign in"
              className="max-w-md w-full rounded-lg border border-light-outline-variant bg-light-surface-container-low p-8 animate-pulse"
            >
              <div className="h-4 w-24 bg-light-surface-container rounded-sm" />
              <div className="mt-3 h-8 w-40 bg-light-surface-container rounded-sm" />
              <div className="mt-4 h-32 w-full bg-light-surface-container rounded-sm" />
            </div>
          </main>
        }
      >
        <SignInClient />
      </Suspense>
      <AppFooter />
    </>
  );
}
