import { Suspense } from 'react';
import { AppHeader } from '@/components/AppHeader';
import { AppFooter } from '@/components/AppFooter';
import { GuideDetailClient } from '@/components/GuideDetailClient';

export default async function GuideDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <>
      <AppHeader />
      <Suspense fallback={<main className="flex-1" />}>
        <GuideDetailClient key={id} guideId={id} />
      </Suspense>
      <AppFooter />
    </>
  );
}
