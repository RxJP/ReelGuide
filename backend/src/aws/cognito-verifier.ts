import { CognitoJwtVerifier } from 'aws-jwt-verify';
import { sanitizeUserId, type BearerTokenVerifier } from '../auth.js';

export interface CognitoVerifierOptions {
  userPoolId: string;
  clientId: string;
  tokenUse?: 'id' | 'access';
}

export function extractBearerToken(
  authorization: string | undefined
): string | undefined {
  if (!authorization) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
  const token = match?.[1]?.trim();
  return token || undefined;
}

/**
 * Verifies Cognito ID tokens (signature, issuer, expiry, audience/clientId)
 * via aws-jwt-verify and maps the `sub` claim to the ReelGuide userId.
 */
export function createCognitoBearerVerifier(
  options: CognitoVerifierOptions
): BearerTokenVerifier {
  const verifier = CognitoJwtVerifier.create({
    userPoolId: options.userPoolId,
    clientId: options.clientId,
    tokenUse: options.tokenUse ?? 'id',
  });

  return async (authorization) => {
    const token = extractBearerToken(authorization);
    if (!token) return undefined;
    const payload = await verifier.verify(token);
    if (typeof payload.sub !== 'string' || !payload.sub.trim()) {
      return undefined;
    }
    return sanitizeUserId(payload.sub);
  };
}
