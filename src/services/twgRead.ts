import api from '@forge/api';
import { kvs } from '@forge/kvs';
import { ECHO_QUERY, EVIDENCE_QUERY, parseEvidenceAnswer } from '../graph/read';
import type { GraphEvidence } from '../graph/read';

/**
 * Reads development evidence linked to a work item from the Teamwork Graph, as
 * the signed-in user: the graph applies that user's permissions, so the answer
 * is cached per user and work item, never shared. The block is optional: when
 * the graph is unavailable the rest of the panel is unaffected.
 */

/**
 * Key of the registered evidence query (docs/TWG.md). A query belongs to one
 * app, so this key works on every site the app is installed on. An
 * administrator can override it in the settings, for example after
 * registering a new version of the query.
 */
export const DEFAULT_EVIDENCE_QUERY_KEY = '15f4c11e-ee83-465c-801e-974b43e80261';
const QUERY_KEY_SETTING = 'twg-query-key';
const CACHE_PREFIX = 'twg-evidence';
const CACHE_MINUTES = 5;
const RETRY_DELAYS_MS = [1000, 3000, 6000];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type EvidenceRead =
  | { state: 'not-configured' }
  | { state: 'ok'; items: GraphEvidence[]; readAt: number; attempts: number }
  | { state: 'error'; code: string; message: string; detail: string; retryable: boolean; attempts: number };

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export const getQueryKey = async (): Promise<{ key: string; source: 'setting' | 'built-in' } | null> => {
  const stored = await kvs.get<string>(QUERY_KEY_SETTING);
  if (typeof stored === 'string' && UUID.test(stored)) return { key: stored, source: 'setting' };
  return UUID.test(DEFAULT_EVIDENCE_QUERY_KEY) ? { key: DEFAULT_EVIDENCE_QUERY_KEY, source: 'built-in' } : null;
};

/** Saves an override, or removes it when the key is empty. Returns false for a malformed key. */
export const saveQueryKey = async (input: unknown): Promise<boolean> => {
  const key = typeof input === 'string' ? input.trim() : '';
  if (key === '') {
    await kvs.delete(QUERY_KEY_SETTING);
    return true;
  }
  if (!UUID.test(key)) return false;
  await kvs.set(QUERY_KEY_SETTING, key);
  return true;
};

const callGraph = async (query: string, variables?: Record<string, unknown>): Promise<{ status: number; body: unknown }> => {
  const response = await api.asUser().requestTeamworkGraph(query, variables);
  const text = await response.text();
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  return { status: response.status, body };
};

const issueAri = (cloudId: string, issueId: string): string => `ari:cloud:jira:${cloudId}:issue/${issueId}`;

/** One read, retried while the graph says it is busy. Stays well inside the resolver time limit. */
const readOnce = async (queryKey: string, cloudId: string, issueId: string): Promise<EvidenceRead> => {
  let attempts = 0;
  for (;;) {
    attempts += 1;
    const answer = await callGraph(EVIDENCE_QUERY, { queryKey, queryParams: { issueAri: issueAri(cloudId, issueId) } });
    const parsed = parseEvidenceAnswer(answer.status, answer.body);
    if (parsed.ok) return { state: 'ok', items: parsed.items, readAt: Date.now(), attempts };
    const delay = RETRY_DELAYS_MS[attempts - 1];
    if (!parsed.retryable || delay === undefined) {
      return { state: 'error', code: parsed.code, message: parsed.message, detail: parsed.detail, retryable: parsed.retryable, attempts };
    }
    await sleep(delay);
  }
};

export const readGraphEvidence = async (
  cloudId: string,
  issueId: string,
  accountId: string,
  options: { fresh?: boolean } = {},
): Promise<EvidenceRead> => {
  const queryKey = await getQueryKey();
  if (!queryKey) return { state: 'not-configured' };
  const cacheKey = `${CACHE_PREFIX}:${accountId}:${issueId}`;
  if (!options.fresh) {
    const cached = await kvs.get<EvidenceRead>(cacheKey);
    if (cached?.state === 'ok') return cached;
  }
  const result = await readOnce(queryKey.key, cloudId, issueId);
  if (result.state === 'ok') {
    await kvs.set(cacheKey, result, { ttl: { value: CACHE_MINUTES, unit: 'MINUTES' } });
  } else if (result.state === 'error') {
    console.warn(`twg: read failed with ${result.code} after ${result.attempts} attempts: ${result.detail}`);
  }
  return result;
};

/** Settings diagnostics: can this user reach the graph at all? */
export const echoGraph = async (): Promise<{ ok: boolean; detail: string }> => {
  const answer = await callGraph(ECHO_QUERY);
  const data = (answer.body as { data?: { echo?: unknown } } | null)?.data;
  return answer.status === 200 && typeof data?.echo === 'string'
    ? { ok: true, detail: 'The Teamwork Graph answered.' }
    : { ok: false, detail: `The Teamwork Graph did not answer as expected (HTTP ${answer.status}).` };
};
