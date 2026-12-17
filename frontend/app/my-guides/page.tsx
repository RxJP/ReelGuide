import { AppHeader } from '@/components/AppHeader';
import { AppFooter } from '@/components/AppFooter';
import { AuthGate } from '@/components/AuthGate';
import { MyGuidesClient } from '@/components/MyGuidesClient';

export default function MyGuidesPage() {
  return (
    <>
      <AppHeader />
      <AuthGate label="My Guides">
        <MyGuidesClient />
      </AuthGate>
      <AppFooter />
    </>
  );
}
