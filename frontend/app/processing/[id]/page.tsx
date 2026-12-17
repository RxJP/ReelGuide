import { Suspense } from 'react';
import { AppHeader } from '@/components/AppHeader';
import { AppFooter } from '@/components/AppFooter';
import { ProcessingClient } from '@/components/ProcessingClient';

export default async function ProcessingDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <>
      <AppHeader />
      <Suspense fallback={<main className="flex-1" />}>
        <ProcessingClient key={id} guideId={id} />
      </Suspense>
      <AppFooter />
    </>
  );
}
