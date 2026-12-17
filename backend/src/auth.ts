import { createHash } from 'node:crypto';
import type { Context } from 'hono';
import type { AppDeps } from './deps.js';
import { badRequest, unauthorized } from './errors.js';

export interface AuthUser {
  userId: string;
}

/** Verifies a bearer token (e.g. Cognito ID token) and returns the userId. */
export type BearerTokenVerifier = (
  authorization: string | undefined
) => Promise<string | undefined>;

export function sanitizeUserId(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9._@-]/g, '_')
    .slice(0, 64);
  return cleaned || 'local-user';
}

/**
 * Local auth resolver.
 *
 * - JWT-shaped tokens: decode the payload and use the `sub` claim.
 * - Plain tokens: used directly as the userId (e.g. `Bearer alice`).
 *
 * In Cognito mode, `deps.verifyBearerToken` (aws-jwt-verify) replaces this.
 */
export function resolveUserId(authorization: string | undefined): string | undefined {
  if (!authorization) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
  if (!match) return undefined;
  const token = match[1]?.trim();
  if (!token) return undefined;

  const parts = token.split('.');
  if (parts.length === 3 && parts[1]) {
    try {
      const payload = JSON.parse(
        Buffer.from(parts[1], 'base64url').toString('utf8')
      ) as { sub?: unknown };
      if (typeof payload.sub === 'string' && payload.sub.trim()) {
        return sanitizeUserId(payload.sub);
      }
      if (typeof payload.sub === 'number') {
        return sanitizeUserId(String(payload.sub));
      }
    } catch {
      // Fall through to hashing malformed JWT tokens.
    }
    return `user_${createHash('sha256').update(token).digest('hex').slice(0, 16)}`;
  }

  return sanitizeUserId(token);
}

export async function resolveRequestUserId(
  c: Context,
  deps: AppDeps
): Promise<string | undefined> {
  const authorization = c.req.header('authorization');
  if (deps.config.authMode === 'cognito') {
    if (!deps.verifyBearerToken) return undefined;
    try {
      return await deps.verifyBearerToken(authorization);
    } catch {
      return undefined;
    }
  }
  return resolveUserId(authorization);
}

export async function optionalUserId(
  c: Context,
  deps: AppDeps
): Promise<string | undefined> {
  return resolveRequestUserId(c, deps);
}

export async function requireUserId(c: Context, deps: AppDeps): Promise<string> {
  const userId = await resolveRequestUserId(c, deps);
  if (!userId) {
    throw unauthorized('Missing or invalid Authorization bearer token');
  }
  return userId;
}

export async function readJsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw badRequest('INVALID_JSON', 'Request body must be valid JSON');
  }
}
