'use client';

import { useEffect, useSyncExternalStore } from 'react';
import {
  completeNewPasswordCognito,
  autoSignInCognito,
  confirmSignUpCognito,
  getCognitoConfig,
  getCognitoErrorCode,
  getCognitoErrorMessage,
  getCognitoSession,
  resendSignUpCodeCognito,
  signInCognito,
  signUpCognito,
  signOutCognito,
  subscribeCognitoAuthEvents,
  type CognitoChallenge,
  type CognitoSessionResult,
} from './cognito';

export const AUTH_TOKEN_STORAGE_KEY = 'reelguide_dev_token';
export const AUTH_TOKEN_EVENT = 'reelguide:auth-token-updated';

export const DEFAULT_DEV_AUTH_TOKEN = (
  process.env.NEXT_PUBLIC_DEV_AUTH_TOKEN || 'dev-user'
).trim();

export type AuthMode = 'local' | 'cognito';
export type AuthStatus = 'loading' | 'authenticated' | 'unauthenticated';

export interface CurrentUser {
  userId: string;
  displayName: string;
  initials: string;
  token: string;
  email?: string;
  username?: string;
}

export interface AuthSnapshot {
  mode: AuthMode;
  status: AuthStatus;
  user: CurrentUser | null;
  error: string | null;
}

function sanitizeUserId(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9._@-]/g, '_')
    .slice(0, 64);
  return cleaned || 'local-user';
}

/** Mirrors the backend local auth resolver: JWT `sub` claim or raw token. */
export function userIdFromToken(token: string): string {
  const trimmed = token.trim();
  if (!trimmed) return 'local-user';
  const parts = trimmed.split('.');
  if (parts.length === 3 && parts[1]) {
    try {
      const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
      const payload = JSON.parse(atob(padded)) as { sub?: unknown };
      if (typeof payload.sub === 'string' && payload.sub.trim()) {
        return sanitizeUserId(payload.sub);
      }
      if (typeof payload.sub === 'number') {
        return sanitizeUserId(String(payload.sub));
      }
    } catch {
      // Fall back to a stable user id derived from the token itself.
    }
  }
  return sanitizeUserId(trimmed);
}

function displayNameFromUserId(userId: string): string {
  if (/^user_[0-9a-f]+$/i.test(userId)) {
    return `User ${userId.slice(5, 9)}`;
  }
  const words = userId
    .split(/[-_.@\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1));
  return words.join(' ') || 'Local User';
}

function initialsFromDisplayName(displayName: string): string {
  const words = displayName.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0]?.charAt(0) ?? ''}${words[1]?.charAt(0) ?? ''}`.toUpperCase();
  }
  return displayName.slice(0, 2).toUpperCase() || 'RG';
}

export function userFromToken(token: string): CurrentUser {
  const userId = userIdFromToken(token);
  const displayName = displayNameFromUserId(userId);
  return {
    userId,
    displayName,
    initials: initialsFromDisplayName(displayName),
    token,
  };
}

export function getAuthMode(): AuthMode {
  const explicit = (process.env.NEXT_PUBLIC_AUTH_MODE ?? '')
    .trim()
    .toLowerCase();
  if (explicit === 'local') return 'local';
  if (explicit === 'cognito') return 'cognito';
  return getCognitoConfig() ? 'cognito' : 'local';
}

export function isCognitoAuthEnabled(): boolean {
  return getAuthMode() === 'cognito';
}

/** Local dev token resolution. */
export function getLocalAuthToken(): string {
  if (typeof window === 'undefined') return DEFAULT_DEV_AUTH_TOKEN;
  try {
    const stored = window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)?.trim();
    return stored || DEFAULT_DEV_AUTH_TOKEN;
  } catch {
    return DEFAULT_DEV_AUTH_TOKEN;
  }
}

export function setAuthToken(token: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (token && token.trim()) {
      window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token.trim());
    } else {
      window.localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    }
    window.dispatchEvent(new CustomEvent(AUTH_TOKEN_EVENT));
  } catch {
    // Ignore storage failures (e.g. private mode).
  }
}

function localSnapshot(token: string): AuthSnapshot {
  return {
    mode: 'local',
    status: 'authenticated',
    user: userFromToken(token),
    error: null,
  };
}

function userFromCognitoSession(session: CognitoSessionResult): CurrentUser {
  return {
    userId: session.userId,
    displayName: session.displayName,
    initials: session.initials,
    token: session.token,
    email: session.email,
    username: session.username,
  };
}

const INITIAL_SNAPSHOT: AuthSnapshot =
  getAuthMode() === 'local'
    ? localSnapshot(DEFAULT_DEV_AUTH_TOKEN)
    : { mode: 'cognito', status: 'loading', user: null, error: null };

let snapshot: AuthSnapshot = INITIAL_SNAPSHOT;
let initialized = false;
let initPromise: Promise<void> | null = null;
let authEventsSubscribed = false;
const listeners = new Set<() => void>();

function emit(next: AuthSnapshot): void {
  if (
    snapshot.mode === next.mode &&
    snapshot.status === next.status &&
    snapshot.error === next.error &&
    snapshot.user?.userId === next.user?.userId &&
    snapshot.user?.token === next.user?.token &&
    snapshot.user?.displayName === next.user?.displayName
  ) {
    return;
  }
  snapshot = next;
  for (const listener of listeners) listener();
}

function emitLocalFromStorage(): void {
  emit(localSnapshot(getLocalAuthToken()));
}

function applyCognitoSession(session: CognitoSessionResult): void {
  emit({
    mode: 'cognito',
    status: 'authenticated',
    user: userFromCognitoSession(session),
    error: null,
  });
}

async function refreshCognitoState(): Promise<void> {
  if (getAuthMode() !== 'cognito') return;
  try {
    const session = await getCognitoSession();
    if (session) {
      applyCognitoSession(session);
    } else {
      emit({
        mode: 'cognito',
        status: 'unauthenticated',
        user: null,
        error: null,
      });
    }
  } catch {
    emit({
      mode: 'cognito',
      status: 'unauthenticated',
      user: null,
      error: null,
    });
  }
}

/**
 * Restores the auth session once (Cognito) or syncs the local dev token.
 * Safe to call from effects and multiple components.
 */
export function initializeAuth(): Promise<void> {
  if (initialized) return Promise.resolve();
  if (initPromise) return initPromise;

  initPromise = (async () => {
    if (getAuthMode() === 'local') {
      emitLocalFromStorage();
      if (typeof window !== 'undefined') {
        const sync = () => emitLocalFromStorage();
        window.addEventListener(AUTH_TOKEN_EVENT, sync);
        window.addEventListener('storage', sync);
      }
      initialized = true;
      return;
    }

    await refreshCognitoState();
    if (!authEventsSubscribed) {
      authEventsSubscribed = true;
      try {
        await subscribeCognitoAuthEvents((event) => {
          if (event.event === 'signedOut') {
            emit({
              mode: 'cognito',
              status: 'unauthenticated',
              user: null,
              error: null,
            });
          } else if (event.event === 'signedIn') {
            void refreshCognitoState();
          }
        });
      } catch {
        authEventsSubscribed = false;
      }
    }
    initialized = true;
  })();

  return initPromise;
}

function subscribeAuth(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getAuthSnapshot(): AuthSnapshot {
  return snapshot;
}

export function useAuth(): AuthSnapshot {
  const state = useSyncExternalStore(
    subscribeAuth,
    getAuthSnapshot,
    getAuthSnapshot
  );
  useEffect(() => {
    void initializeAuth();
  }, []);
  return state;
}

export function useCurrentUser(): CurrentUser | null {
  return useAuth().user;
}

/**
 * Async token resolution used by `api-client.ts`.
 * Local mode returns the dev token; Cognito mode restores/refreshes the
 * session through the SDK and returns the current ID token.
 */
export async function getAuthToken(): Promise<string> {
  if (getAuthMode() === 'local') return getLocalAuthToken();

  await initializeAuth();
  try {
    const session = await getCognitoSession();
    if (session) {
      applyCognitoSession(session);
      return session.token;
    }
  } catch {
    // Fall through: treat as signed out so public calls still work.
  }
  emit({ mode: 'cognito', status: 'unauthenticated', user: null, error: null });
  return '';
}

export interface SignInResult {
  challenge: CognitoChallenge | null;
}

export interface SignUpResult {
  requiresConfirmation: boolean;
}

/** Creates a Cognito user and reports whether an email confirmation is needed. */
export async function signUp(
  fullName: string,
  email: string,
  password: string
): Promise<SignUpResult> {
  const result = await signUpCognito({ fullName, email, password });
  if (result.nextStep.signUpStep === 'CONFIRM_SIGN_UP') {
    return { requiresConfirmation: true };
  }
  if (result.isSignUpComplete) {
    const signedIn = await signInCognito(email, password);
    if (signedIn.session) applyCognitoSession(signedIn.session);
    else {
      throw new Error('Account created. Please sign in to continue.');
    }
  }
  return { requiresConfirmation: false };
}

/** Confirms the email code and establishes a Cognito session. */
export async function confirmSignUp(
  email: string,
  confirmationCode: string,
  password: string
): Promise<void> {
  const result = await confirmSignUpCognito(email, confirmationCode);
  if (result.nextStep.signUpStep === 'COMPLETE_AUTO_SIGN_IN') {
    const autoSignIn = await autoSignInCognito();
    if (autoSignIn.isSignedIn) {
      const session = await getCognitoSession();
      if (session) {
        applyCognitoSession(session);
        return;
      }
    }
  }

  const signedIn = await signInCognito(email, password);
  if (signedIn.session) {
    applyCognitoSession(signedIn.session);
    return;
  }
  throw new Error('Your email is confirmed. Please sign in to continue.');
}

export async function resendSignUpCode(email: string): Promise<void> {
  await resendSignUpCodeCognito(email);
}

export async function signIn(
  username: string,
  password: string
): Promise<SignInResult> {
  const result = await signInCognito(username, password);
  if (result.session) {
    applyCognitoSession(result.session);
    return { challenge: null };
  }
  return { challenge: result.challenge };
}

export async function completeNewPassword(newPassword: string): Promise<void> {
  const session = await completeNewPasswordCognito(newPassword);
  applyCognitoSession(session);
}

export async function signOut(): Promise<void> {
  if (getAuthMode() === 'local') {
    setAuthToken(null);
    emitLocalFromStorage();
    return;
  }
  await signOutCognito();
  emit({ mode: 'cognito', status: 'unauthenticated', user: null, error: null });
}

export { getCognitoErrorMessage as getAuthErrorMessage };
export { getCognitoErrorCode as getAuthErrorCode };
