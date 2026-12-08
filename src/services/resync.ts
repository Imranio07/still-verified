import api, { route } from '@forge/api';
import { Queue } from '@forge/events';
import { kvs } from '@forge/kvs';
import { ITEM_KINDS } from '../domain/settings';
import type { AppSettings } from '../domain/settings';
import { getTrackedKeys } from '../storage/items';
import { getRecentChangeIds } from '../storage/ledger';
import { callJira } from './jira';
import { syncIssue } from './jiraSync';
import { recomputeChanges, recomputeItems } from './recompute';
import { loadSettings } from './settingsStore';

/**
 * Background job that applies changed rules to everything already tracked.
 * It runs in a queue consumer, which may take minutes: reading every mapped
 * work item from Jira does not fit into a resolver call.
 */

export const RESYNC_QUEUE = 'resync';
const STATUS_KEY = 'resync-status';
const ISSUE_LIMIT = 3000;
const CHANGE_LIMIT = 1000;
const PARALLEL = 5;
const BATCH = 25;

/** `full` re-reads work items from Jira; `evaluate` only recomputes with the stored projection. */
export type ResyncScope = 'full' | 'evaluate';

export interface ResyncStatus {
  state: 'idle' | 'queued' | 'running' | 'done' | 'failed';
  scope: ResyncScope;
  requestedAt: number;
  finishedAt: number | null;
  workItemsRead: number;
  workItemsEvaluated: number;
  message: string | null;
}

const queue = new Queue({ key: RESYNC_QUEUE });

export const getResyncStatus = async (): Promise<ResyncStatus> =>
  (await kvs.get<ResyncStatus>(STATUS_KEY)) ?? {
    state: 'idle',
    scope: 'evaluate',
    requestedAt: 0,
    finishedAt: null,
    workItemsRead: 0,
    workItemsEvaluated: 0,
    message: null,
  };

export const requestResync = async (scope: ResyncScope, now: number): Promise<ResyncStatus> => {
  const status: ResyncStatus = {
    state: 'queued',
    scope,
    requestedAt: now,
    finishedAt: null,
    workItemsRead: 0,
    workItemsEvaluated: 0,
    message: null,
  };
  await kvs.set(STATUS_KEY, status);
  await queue.push({ body: { scope } });
  return status;
};

const quoteJql = (value: string): string => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** JQL for every work item the mapping could classify. Null when nothing is mapped. */
export const mappedIssuesJql = (settings: AppSettings): string | null => {
  const typeIds = [...new Set(ITEM_KINDS.flatMap((kind) => settings.mapping.issueTypeIds[kind]))];
  const labels = [...new Set(ITEM_KINDS.flatMap((kind) => settings.mapping.labels[kind]))];
  const clauses: string[] = [];
  // Ids are validated when settings are stored; labels are free text and are quoted.
  if (typeIds.length > 0) clauses.push(`issuetype in (${typeIds.map(quoteJql).join(', ')})`);
  if (labels.length > 0) clauses.push(`labels in (${labels.map(quoteJql).join(', ')})`);
  return clauses.length > 0 ? `${clauses.join(' OR ')} ORDER BY key` : null;
};

const searchKeys = async (jql: string): Promise<string[]> => {
  const keys: string[] = [];
  let nextPageToken: string | undefined;
  do {
    const page = await callJira<{ issues?: Array<{ key?: string }>; nextPageToken?: string }>(
      api.asApp(),
      route`/rest/api/3/search/jql`,
      { method: 'POST', body: { jql, fields: ['issuetype'], maxResults: 100, ...(nextPageToken ? { nextPageToken } : {}) } },
    );
    if (!page.ok) throw new Error(`Jira search failed with status ${page.status}`);
    for (const issue of page.data?.issues ?? []) if (issue.key) keys.push(issue.key);
    nextPageToken = page.data?.nextPageToken;
  } while (nextPageToken && keys.length < ISSUE_LIMIT);
  return keys.slice(0, ISSUE_LIMIT);
};

const inBatches = async <T>(items: readonly T[], size: number, work: (batch: T[]) => Promise<void>): Promise<void> => {
  for (let i = 0; i < items.length; i += size) await work(items.slice(i, i + size));
};

export const runResync = async (scope: ResyncScope): Promise<void> => {
  const started = await getResyncStatus();
  const status: ResyncStatus = { ...started, state: 'running', scope };
  await kvs.set(STATUS_KEY, status);
  const now = Date.now();

  try {
    const settings = await loadSettings();
    if (scope === 'full') {
      // Work items the new mapping covers, plus everything tracked so far:
      // items that no longer match are dropped when they are read again.
      const jql = mappedIssuesJql(settings);
      const keys = [...new Set([...(jql ? await searchKeys(jql) : []), ...(await getTrackedKeys(false, ISSUE_LIMIT))])];
      await inBatches(keys, PARALLEL, async (batch) => {
        await Promise.all(batch.map((key) => syncIssue(key, settings, now)));
      });
      status.workItemsRead = keys.length;
      if (keys.length >= ISSUE_LIMIT) status.message = `Only the first ${ISSUE_LIMIT} work items were read.`;
    }

    const targets = await getTrackedKeys(true, ISSUE_LIMIT);
    await inBatches(targets, BATCH, async (batch) => {
      await recomputeItems(batch, settings, now);
    });
    status.workItemsEvaluated = targets.length;
    await inBatches(await getRecentChangeIds(CHANGE_LIMIT), 50, async (batch) => {
      await recomputeChanges(batch, settings, now);
    });

    status.state = 'done';
    status.finishedAt = Date.now();
    await kvs.set(STATUS_KEY, status);
    console.log(`resync: ${scope} done, read ${status.workItemsRead}, evaluated ${status.workItemsEvaluated}`);
  } catch (error) {
    status.state = 'failed';
    status.finishedAt = Date.now();
    status.message = 'The rules could not be applied to all work items. Save the rules again to retry.';
    await kvs.set(STATUS_KEY, status);
    console.error(`resync: failed: ${error instanceof Error ? error.message : String(error)}`);
  }
};
