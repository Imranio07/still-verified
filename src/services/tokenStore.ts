import { kvs } from '@forge/kvs';
import { generateToken, hashToken, tokenHint, tokenMatchesHash } from '../domain/token';

const TOKEN_KEY = 'ingest-token';

interface StoredToken {
  hash: string;
  hint: string;
  createdAt: number;
  createdBy: string;
}

export interface TokenInfo {
  hint: string;
  createdAt: number;
  createdBy: string;
}

const isStoredToken = (value: unknown): value is StoredToken =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as StoredToken).hash === 'string' &&
  typeof (value as StoredToken).hint === 'string' &&
  typeof (value as StoredToken).createdAt === 'number' &&
  typeof (value as StoredToken).createdBy === 'string';

const readStored = async (): Promise<StoredToken | null> => {
  const stored = await kvs.getSecret<unknown>(TOKEN_KEY);
  return isStoredToken(stored) ? stored : null;
};

/** What an administrator may see about the active token. Never the token or its hash. */
export const getTokenInfo = async (): Promise<TokenInfo | null> => {
  const stored = await readStored();
  return stored ? { hint: stored.hint, createdAt: stored.createdAt, createdBy: stored.createdBy } : null;
};

/**
 * Creates a token and replaces the previous one, which stops working at once.
 * The returned token is the only copy: only its hash is stored.
 */
export const createToken = async (accountId: string, now: number): Promise<string> => {
  const token = generateToken();
  const stored: StoredToken = { hash: hashToken(token), hint: tokenHint(token), createdAt: now, createdBy: accountId };
  await kvs.setSecret(TOKEN_KEY, stored);
  return token;
};

export const revokeToken = async (): Promise<void> => {
  await kvs.deleteSecret(TOKEN_KEY);
};

/** False when no token exists, so ingestion is closed until an administrator creates one. */
export const verifyToken = async (presented: string): Promise<boolean> => {
  const stored = await readStored();
  if (!stored) return false;
  return tokenMatchesHash(presented, stored.hash);
};
