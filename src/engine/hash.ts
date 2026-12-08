import { createHash } from 'node:crypto';

export const sha256Hex = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/**
 * Deterministic identity for a list of parts. The separator cannot appear in
 * issue keys, ids or hashes, so different part lists never collide by joining.
 */
export const stableKey = (parts: readonly string[]): string => sha256Hex(parts.join('\u001f'));
