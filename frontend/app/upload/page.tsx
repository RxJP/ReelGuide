import { AppHeader } from '@/components/AppHeader';
import { AppFooter } from '@/components/AppFooter';
import { AuthGate } from '@/components/AuthGate';
import { UploadClient } from '@/components/UploadClient';

export default function UploadPage() {
  return (
    <>
      <AppHeader />
      <AuthGate label="the upload page">
        <UploadClient />
      </AuthGate>
      <AppFooter />
    </>
  );
}
