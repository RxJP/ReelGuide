import { Suspense } from 'react';
import { AppHeader } from '@/components/AppHeader';
import { AppFooter } from '@/components/AppFooter';
import { ProcessingClient } from '@/components/ProcessingClient';

export default function ProcessingIndexPage() {
  return (
    <>
      <AppHeader />
      <Suspense fallback={<main className="flex-1" />}>
        <ProcessingClient />
      </Suspense>
      <AppFooter />
    </>
  );
}
