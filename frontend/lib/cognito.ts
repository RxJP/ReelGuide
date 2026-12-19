import type { AuthEvent } from 'amazon-cognito-identity-js';

export interface CognitoConfig {
  userPoolId: string;
  clientId: string;
  region?: string;
}

export interface CognitoSessionResult {
  /** ID token (preferred for the API bearer header). */
  token: string;
  idToken: string;
  accessToken: string;
  userId: string;
  username?: string;
  email?: string;
  displayName: string;
  initials: string;
}

export type CognitoAuthInstance = import('amazon-cognito-identity-js').CognitoAuth;

export type CognitoChallenge = 'NEW_PASSWORD_REQUIRED';

export class CognitoFlowError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'CognitoFlowError';
    this.code = code;
  }
}

function readEnv(value: string | undefined): string {
  return (value ?? '').trim();
}

/**
 * Returns the browser Cognito config when both the user pool and SPA client
 * IDs are configured. Next.js inlines direct `NEXT_PUBLIC_*` references.
 */
export function getCognitoConfig(): CognitoConfig | null {
  const userPoolId = readEnv(process.env.NEXT_PUBLIC_COGNITO_USER_POOL_ID);
  const clientId = readEnv(process.env.NEXT_PUBLIC_COGNITO_CLIENT_ID);
  if (!userPoolId || !clientId) return null;
  const explicitRegion = readEnv(process.env.NEXT_PUBLIC_COGNITO_REGION);
  const region = explicitRegion || userPoolId.split('_')[0] || undefined;
  return { userPoolId, clientId, region };
}

let authPromise: Promise<CognitoAuthInstance> | null = null;

async function getCognitoAuth(): Promise<CognitoAuthInstance> {
  if (!authPromise) {
    const config = getCognitoConfig();
    if (!config) {
      throw new CognitoFlowError(
        'COGNITO_NOT_CONFIGURED',
        'Cognito is not configured. Set NEXT_PUBLIC_COGNITO_USER_POOL_ID and NEXT_PUBLIC_COGNITO_CLIENT_ID.'
      );
    }
    authPromise = import('amazon-cognito-identity-js')
      .then(({ createCognitoAuth }) => createCognitoAuth(config))
      .catch((error: unknown) => {
        authPromise = null;
        throw error;
      });
  }
  return authPromise;
}

function readStringField(
  payload: Record<string, unknown> | undefined,
  key: string
): string | undefined {
  const value = payload?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function initialsFromName(name: string): string {
  const words = name.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0]?.charAt(0) ?? ''}${words[1]?.charAt(0) ?? ''}`.toUpperCase();
  }
  return name.slice(0, 2).toUpperCase() || 'RG';
}

function deriveDisplayName(input: {
  name?: string;
  givenName?: string;
  familyName?: string;
  email?: string;
  username?: string;
  userId: string;
}): string {
  if (input.name) return input.name;
  const full = [input.givenName, input.familyName].filter(Boolean).join(' ').trim();
  if (full) return full;
  if (input.email) return input.email.split('@')[0] || input.email;
  if (input.username) return input.username;
  return input.userId;
}

function sessionToResult(
  session: import('amazon-cognito-identity-js').AuthSession
): CognitoSessionResult | null {
  const idToken = session.tokens?.idToken?.toString() ?? '';
  const accessToken = session.tokens?.accessToken?.toString() ?? '';
  const token = idToken || accessToken;
  if (!token) return null;

  const payload = (session.tokens?.idToken?.payload ??
    session.tokens?.accessToken?.payload) as
    | Record<string, unknown>
    | undefined;
  const sub =
    readStringField(payload, 'sub') ??
    (typeof session.userSub === 'string' ? session.userSub : undefined) ??
    readStringField(payload, 'cognito:username') ??
    'cognito-user';
  const email = readStringField(payload, 'email');
  const username = readStringField(payload, 'cognito:username');
  const displayName = deriveDisplayName({
    name: readStringField(payload, 'name'),
    givenName: readStringField(payload, 'given_name'),
    familyName: readStringField(payload, 'family_name'),
    email,
    username,
    userId: sub,
  });

  return {
    token,
    idToken: idToken || token,
    accessToken: accessToken || token,
    userId: sub,
    username,
    email,
    displayName,
    initials: initialsFromName(displayName),
  };
}

/** Reads the persisted Cognito session, refreshing tokens when needed. */
export async function getCognitoSession(): Promise<CognitoSessionResult | null> {
  const auth = await getCognitoAuth();
  const session = await auth.fetchAuthSession();
  return sessionToResult(session);
}

export interface SignInOutcome {
  session: CognitoSessionResult | null;
  challenge: CognitoChallenge | null;
}

export async function signInCognito(
  username: string,
  password: string
): Promise<SignInOutcome> {
  const auth = await getCognitoAuth();
  const result = await auth.signIn({ username: username.trim(), password });
  if (result.isSignedIn) {
    return { session: await readSessionAfterSignIn(auth), challenge: null };
  }
  if (result.nextStep.signInStep === 'CONFIRM_SIGN_IN_WITH_NEW_PASSWORD_REQUIRED') {
    return { session: null, challenge: 'NEW_PASSWORD_REQUIRED' };
  }
  throw new CognitoFlowError(
    'UNSUPPORTED_CHALLENGE',
    `This account requires an additional sign-in step (${result.nextStep.signInStep}) that is not supported here yet.`
  );
}

export async function signUpCognito(input: {
  email: string;
  password: string;
  fullName: string;
}): Promise<import('amazon-cognito-identity-js').SignUpOutput> {
  const auth = await getCognitoAuth();
  return auth.signUp({
    username: input.email.trim().toLowerCase(),
    password: input.password,
    options: {
      userAttributes: {
        email: input.email.trim().toLowerCase(),
        name: input.fullName.trim(),
      },
      autoSignIn: true,
    },
  });
}

export async function confirmSignUpCognito(
  email: string,
  confirmationCode: string
): Promise<import('amazon-cognito-identity-js').ConfirmSignUpOutput> {
  const auth = await getCognitoAuth();
  return auth.confirmSignUp({
    username: email.trim().toLowerCase(),
    confirmationCode: confirmationCode.trim(),
  });
}

export async function resendSignUpCodeCognito(
  email: string
): Promise<import('amazon-cognito-identity-js').ResendSignUpCodeOutput> {
  const auth = await getCognitoAuth();
  return auth.resendSignUpCode({ username: email.trim().toLowerCase() });
}

export async function autoSignInCognito(): Promise<
  import('amazon-cognito-identity-js').SignInOutput
> {
  const auth = await getCognitoAuth();
  return auth.autoSignIn();
}

export async function completeNewPasswordCognito(
  newPassword: string
): Promise<CognitoSessionResult> {
  const auth = await getCognitoAuth();
  const result = await auth.confirmSignIn({ challengeResponse: newPassword });
  if (!result.isSignedIn) {
    throw new CognitoFlowError(
      'UNSUPPORTED_CHALLENGE',
      `Sign-in still needs another step (${result.nextStep.signInStep}).`
    );
  }
  const session = await readSessionAfterSignIn(auth);
  if (!session) {
    throw new CognitoFlowError(
      'SESSION_MISSING',
      'Sign-in completed but no Cognito session was returned.'
    );
  }
  return session;
}

async function readSessionAfterSignIn(
  auth: CognitoAuthInstance
): Promise<CognitoSessionResult | null> {
  const session = await auth.fetchAuthSession();
  return sessionToResult(session);
}

export async function signOutCognito(): Promise<void> {
  const auth = await getCognitoAuth();
  await auth.signOut();
}

/**
 * Subscribes to Cognito auth events (including cross-tab sign-in/out).
 * Token refresh events are ignored by callers to avoid refresh loops.
 */
export async function subscribeCognitoAuthEvents(
  listener: (event: AuthEvent) => void
): Promise<() => void> {
  const auth = await getCognitoAuth();
  return auth.listen(listener);
}

export function getCognitoErrorCode(error: unknown): string | undefined {
  if (error instanceof CognitoFlowError) return error.code;
  if (error instanceof Error && 'name' in error && typeof error.name === 'string') {
    return error.name;
  }
  return undefined;
}

export function getCognitoErrorMessage(error: unknown): string {
  if (error instanceof CognitoFlowError) return error.message;
  const name =
    error instanceof Error && typeof error.name === 'string' ? error.name : '';
  const fallback =
    error instanceof Error && error.message
      ? error.message
      : 'Sign-in failed. Please try again.';

  switch (name) {
    case 'NotAuthorizedException':
    case 'UserNotFoundException':
      return 'Incorrect email or password.';
    case 'UserNotConfirmedException':
      return 'Your account is not confirmed yet. Check your email for the verification code.';
    case 'PasswordResetRequiredException':
      return 'Your account requires a password reset before signing in.';
    case 'InvalidPasswordException':
      return 'That password does not meet the account password requirements.';
    case 'UsernameExistsException':
      return 'An account already exists for this email. Try signing in instead.';
    case 'CodeMismatchException':
      return 'That confirmation code is incorrect. Check the email and try again.';
    case 'ExpiredCodeException':
      return 'That confirmation code has expired. Request a new code and try again.';
    case 'InvalidParameterException':
      return fallback;
    case 'TooManyRequestsException':
    case 'LimitExceededException':
      return 'Too many attempts. Please wait a moment and try again.';
    case 'NetworkError':
    case 'TimeoutError':
      return 'Unable to reach Cognito. Check your connection and try again.';
    case 'InvalidUserPoolId':
    case 'InvalidUserPoolIdException':
    case 'COGNITO_NOT_CONFIGURED':
      return (
        error instanceof Error
          ? error.message
          : 'Cognito is not configured correctly.'
      );
    default:
      return fallback;
  }
}
