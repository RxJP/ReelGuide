'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, LogOut } from 'lucide-react';
import {
  completeNewPassword,
  getAuthErrorMessage,
  isCognitoAuthEnabled,
  signIn,
  signOut,
  useAuth,
} from '@/lib/auth';

const inputClass =
  'w-full rounded-sm border border-light-outline-variant bg-light-surface px-3.5 py-2.5 text-sm text-light-on-surface placeholder:text-light-on-surface-variant/70 focus:outline-none focus:border-light-primary focus:ring-1 focus:ring-light-primary transition-colors';
const labelClass =
  'block font-label text-xs font-semibold uppercase tracking-wide text-light-on-surface-variant mb-1.5';

function safeNextPath(raw: string | null): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) return '/';
  return raw;
}

export function SignInClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const auth = useAuth();
  const nextPath = safeNextPath(searchParams.get('next'));

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [needsNewPassword, setNeedsNewPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cognitoEnabled = isCognitoAuthEnabled();

  if (!cognitoEnabled) {
    return (
      <main className="flex-1 flex items-center justify-center px-4 py-16">
        <div className="max-w-md w-full rounded-lg border border-light-outline-variant bg-light-surface-container-low p-8">
          <p className="font-label text-xs font-semibold uppercase tracking-widest text-light-accent-burgundy">
            Local dev auth
          </p>
          <h1 className="mt-2 font-headline font-bold text-2xl text-light-on-surface">
            No sign-in needed locally
          </h1>
          <p className="mt-2 text-sm text-light-on-surface-variant leading-relaxed">
            Cognito is not configured, so ReelGuide is using the local dev bearer
            token <code className="font-mono text-xs">{auth.user?.userId ?? 'dev-user'}</code>.
            Add <code className="font-mono text-xs">NEXT_PUBLIC_COGNITO_USER_POOL_ID</code>{' '}
            and <code className="font-mono text-xs">NEXT_PUBLIC_COGNITO_CLIENT_ID</code>{' '}
            to enable Cognito sign-in.
          </p>
          <Link
            href="/"
            className="mt-5 inline-flex items-center gap-1.5 font-label text-sm font-semibold text-light-primary hover:underline"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            Back to Explore
          </Link>
        </div>
      </main>
    );
  }

  if (auth.status === 'loading') {
    return (
      <main className="flex-1 flex items-center justify-center px-4 py-16">
        <div
          role="status"
          aria-label="Checking your session"
          className="max-w-md w-full rounded-lg border border-light-outline-variant bg-light-surface-container-low p-8 animate-pulse"
        >
          <div className="h-4 w-24 bg-light-surface-container rounded-sm" />
          <div className="mt-3 h-8 w-48 bg-light-surface-container rounded-sm" />
          <div className="mt-4 h-20 w-full bg-light-surface-container rounded-sm" />
        </div>
      </main>
    );
  }

  if (auth.status === 'authenticated' && auth.user) {
    const handleSignOut = async () => {
      setSigningOut(true);
      try {
        await signOut();
        router.replace('/');
        router.refresh();
      } finally {
        setSigningOut(false);
      }
    };

    return (
      <main className="flex-1 flex items-center justify-center px-4 py-16">
        <div className="max-w-md w-full rounded-lg border border-light-outline-variant bg-light-surface-container-low p-8">
          <p className="font-label text-xs font-semibold uppercase tracking-widest text-light-accent-burgundy">
            Signed in
          </p>
          <h1 className="mt-2 font-headline font-bold text-2xl text-light-on-surface">
            Welcome, {auth.user.displayName}
          </h1>
          <p className="mt-1 text-sm text-light-on-surface-variant break-all">
            {auth.user.email || auth.user.userId}
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <Link
              href={nextPath}
              className="inline-flex items-center justify-center px-4 py-2 rounded-sm bg-light-accent-orange text-light-on-accent-orange border border-light-primary font-label text-sm font-semibold"
            >
              Continue
            </Link>
            <button
              type="button"
              onClick={handleSignOut}
              disabled={signingOut}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-sm border border-light-outline-variant bg-light-surface text-light-on-surface font-label text-sm font-semibold hover:border-light-primary disabled:opacity-60"
            >
              <LogOut className="w-4 h-4" aria-hidden="true" />
              {signingOut ? 'Signing out…' : 'Sign out'}
            </button>
          </div>
        </div>
      </main>
    );
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);

    if (needsNewPassword) {
      if (newPassword.length < 8) {
        setError('Choose a new password with at least 8 characters.');
        return;
      }
      setSubmitting(true);
      try {
        await completeNewPassword(newPassword);
        router.replace(nextPath);
        router.refresh();
      } catch (err) {
        setError(getAuthErrorMessage(err));
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!username.trim() || !password) {
      setError('Enter your email/username and password.');
      return;
    }

    setSubmitting(true);
    try {
      const result = await signIn(username, password);
      if (result.challenge === 'NEW_PASSWORD_REQUIRED') {
        setNeedsNewPassword(true);
        setPassword('');
        setError(null);
        return;
      }
      router.replace(nextPath);
      router.refresh();
    } catch (err) {
      setError(getAuthErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="flex-1 flex items-center justify-center px-4 py-16">
      <div className="max-w-md w-full rounded-lg border border-light-outline-variant bg-light-surface-container-low p-8">
        <p className="font-label text-xs font-semibold uppercase tracking-widest text-light-accent-burgundy">
          ReelGuide account
        </p>
        <h1 className="mt-2 font-headline font-bold text-2xl text-light-on-surface">
          {needsNewPassword ? 'Set a new password' : 'Sign in'}
        </h1>
        {!needsNewPassword ? (
          <p className="mt-2 text-sm text-light-on-surface-variant">
            New to ReelGuide?{' '}
            <Link href="/signup" className="font-semibold text-light-accent-burgundy underline underline-offset-4">Create an account</Link>
          </p>
        ) : null}
        <p className="mt-1 text-sm text-light-on-surface-variant leading-relaxed">
          {needsNewPassword
            ? 'Your Cognito account requires a password change before you can continue.'
            : 'Sign in with your Amazon Cognito account to upload videos and manage your guides.'}
        </p>

        <form onSubmit={handleSubmit} className="mt-6 flex flex-col gap-4" noValidate>
          {needsNewPassword ? (
            <div>
              <label htmlFor="new-password" className={labelClass}>
                New password
              </label>
              <input
                id="new-password"
                name="new-password"
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                className={inputClass}
                placeholder="At least 8 characters"
                disabled={submitting}
                required
              />
            </div>
          ) : (
            <>
              <div>
                <label htmlFor="username" className={labelClass}>
                  Email or username
                </label>
                <input
                  id="username"
                  name="username"
                  type="text"
                  autoComplete="username"
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  className={inputClass}
                  placeholder="you@example.com"
                  disabled={submitting}
                  required
                />
              </div>
              <div>
                <label htmlFor="password" className={labelClass}>
                  Password
                </label>
                <input
                  id="password"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  className={inputClass}
                  placeholder="Your password"
                  disabled={submitting}
                  required
                />
              </div>
            </>
          )}

          {error ? (
            <p
              role="alert"
              className="rounded-sm border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
            >
              {error}
            </p>
          ) : null}

          <button
            type="submit"
            disabled={submitting}
            className="mt-1 inline-flex items-center justify-center px-4 py-2.5 rounded-sm bg-light-accent-orange text-light-on-accent-orange border border-light-primary font-label text-sm font-semibold hover:bg-light-surface-butter hover:text-light-on-surface-butter transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {submitting
              ? 'Signing in…'
              : needsNewPassword
                ? 'Save password & sign in'
                : 'Sign in'}
          </button>

          {needsNewPassword ? (
            <button
              type="button"
              onClick={() => {
                setNeedsNewPassword(false);
                setNewPassword('');
                setError(null);
              }}
              className="font-label text-xs font-semibold text-light-on-surface-variant hover:text-light-on-surface"
              disabled={submitting}
            >
              Back to sign in
            </button>
          ) : (
            <p className="text-xs text-light-on-surface-variant leading-relaxed">
              Use an account created in your ReelGuide Cognito user pool. For local
              development without Cognito, see{' '}
              <Link href="/" className="text-light-primary hover:underline">
                Explore
              </Link>
              .
            </p>
          )}
        </form>
      </div>
    </main>
  );
}
