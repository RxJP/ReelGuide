import { AppHeader } from '@/components/AppHeader';
import { AppFooter } from '@/components/AppFooter';
import { ExploreClient } from '@/components/ExploreClient';

export default function HomePage() {
  return (
    <>
      <AppHeader />
      <ExploreClient />
      <AppFooter />
    </>
  );
}
