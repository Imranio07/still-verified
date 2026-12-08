import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Ingestion token. The app stores only a SHA-256 hash; the token itself is
 * shown to the administrator once, when it is created.
 */

export const TOKEN_PREFIX = 'svt_';

export const generateToken = (): string => `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;

export const hashToken = (token: string): string => createHash('sha256').update(token, 'utf8').digest('hex');

/** Last characters of the token, so an administrator can tell which one is active. */
export const tokenHint = (token: string): string => token.slice(-4);

/** Constant-time comparison of a presented token with a stored hash. */
export const tokenMatchesHash = (token: string, storedHash: string): boolean => {
  const presented = Buffer.from(hashToken(token), 'hex');
  const stored = Buffer.from(storedHash, 'hex');
  // A damaged stored hash has another length and can never match.
  if (presented.length !== stored.length) return false;
  return timingSafeEqual(presented, stored);
};
