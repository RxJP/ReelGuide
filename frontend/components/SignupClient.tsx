'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { SignupSpread } from '@/components/signup/SignupSpread';
import {
  confirmSignUp,
  getAuthErrorCode,
  getAuthErrorMessage,
  isCognitoAuthEnabled,
  resendSignUpCode,
  signUp,
  useAuth,
} from '@/lib/auth';

export function SignupClient() {
  const router = useRouter();
  const auth = useAuth();

  if (!isCognitoAuthEnabled()) {
    return (
      <main className="flex-1 flex items-center justify-center px-4 py-16">
        <section className="max-w-lg rounded-lg border border-light-outline-variant bg-light-surface-container-low p-8">
          <p className="font-label text-xs font-semibold uppercase tracking-widest text-light-accent-burgundy">Account setup</p>
          <h1 className="mt-2 font-headline text-2xl font-bold">Sign up requires Cognito</h1>
          <p className="mt-3 text-sm leading-relaxed text-light-on-surface-variant">
            Public account creation is available when this frontend is configured for the ReelGuide Cognito user pool.
          </p>
          <Link href="/signin" className="mt-5 inline-flex font-label text-sm font-semibold text-light-accent-burgundy underline underline-offset-4">Go to sign in</Link>
        </section>
      </main>
    );
  }

  if (auth.status === 'loading') {
    return (
      <main className="flex-1 flex items-center justify-center px-4 py-16">
        <div role="status" aria-label="Checking your session" className="h-48 w-full max-w-md animate-pulse rounded-lg border border-light-outline-variant bg-light-surface-container-low" />
      </main>
    );
  }

  if (auth.status === 'authenticated') {
    return (
      <main className="flex-1 flex items-center justify-center px-4 py-16">
        <section className="max-w-lg rounded-lg border border-light-outline-variant bg-light-surface-container-low p-8">
          <p className="font-label text-xs font-semibold uppercase tracking-widest text-light-accent-burgundy">Already signed in</p>
          <h1 className="mt-2 font-headline text-2xl font-bold">Welcome, {auth.user?.displayName}</h1>
          <Link href="/my-guides" className="mt-5 inline-flex font-label text-sm font-semibold text-light-accent-burgundy underline underline-offset-4">Go to My Guides</Link>
        </section>
      </main>
    );
  }

  return (
    <SignupSpread
      onSubmitSignup={async ({ fullName, email, password }) => {
        try {
          const result = await signUp(fullName, email, password);
          if (!result.requiresConfirmation) {
            router.replace('/my-guides');
            router.refresh();
          }
          return result;
        } catch (error) {
          if (getAuthErrorCode(error) === 'NotAuthorizedException') {
            throw new Error(
              'This Cognito user pool does not allow public sign-up yet. Enable self-service sign-up for the pool, then try again.'
            );
          }
          throw new Error(getAuthErrorMessage(error));
        }
      }}
      onConfirmSignup={async (email, code, password) => {
        try {
          await confirmSignUp(email, code, password);
          router.replace('/my-guides');
          router.refresh();
        } catch (error) {
          throw new Error(getAuthErrorMessage(error));
        }
      }}
      onResendCode={async (email) => {
        try {
          await resendSignUpCode(email);
        } catch (error) {
          throw new Error(getAuthErrorMessage(error));
        }
      }}
    />
  );
}
