import api, { route } from '@forge/api';
import { Queue } from '@forge/events';
import { kvs } from '@forge/kvs';
import { graph } from '@forge/teamwork-graph';
import { buildObject, commitObject, repositoryObject } from '../graph/objects';
import type { LinkTarget } from '../graph/objects';
import type { RunResult } from '../engine/types';
import type { IngestEvent } from '../ingest/events';
import { changeId } from '../engine/evaluate';
import { getChangeSummaries, getRecentChangeIds, getRecentRuns, getRunRows, loadChanges } from '../storage/ledger';
import { callJira } from './jira';

/**
 * Teamwork Graph connector: sends commits and verification runs to the graph,
 * associated with the work items they concern, once an administrator has
 * connected it in Atlassian Administration. Sending happens in a queue
 * consumer, so CI ingestion never waits for the graph and a failed send can
 * be retried without touching the ledger.
 */

const CONNECTION_KEY = 'graph-connection';
const STATUS_KEY = 'graph-status';
const BASE_URL_KEY = 'site-base-url';
export const GRAPH_QUEUE = 'graph-sync';
const BATCH = 100;
const BACKFILL_CHANGES = 1000;
const BACKFILL_RUNS = 300;

interface Connection {
  connectionId: string;
  connectedAt: number;
}

export interface GraphSyncStatus {
  connected: boolean;
  connectedAt: number | null;
  lastSync: { at: number; kind: string; sent: number; accepted: number; rejected: number; error: string | null } | null;
}

type GraphJob =
  | { kind: 'backfill' }
  | { kind: 'changes'; changeIds: string[] }
  | { kind: 'run'; repo: string; runId: string };

const queue = new Queue({ key: GRAPH_QUEUE });

const getConnection = async (): Promise<Connection | null> => {
  const stored = await kvs.get<Connection>(CONNECTION_KEY);
  return stored && typeof stored.connectionId === 'string' ? stored : null;
};

export const getGraphStatus = async (): Promise<GraphSyncStatus> => {
  const [connection, status] = await Promise.all([getConnection(), kvs.get<GraphSyncStatus['lastSync']>(STATUS_KEY)]);
  return { connected: connection !== null, connectedAt: connection?.connectedAt ?? null, lastSync: status ?? null };
};

/** Connector lifecycle. Forge passes the request object as the first argument. */
export const onConnectionChange = async (request: { action?: string; connectionId?: string } | undefined) => {
  const action = request?.action;
  console.log(`graph: connection ${action ?? 'unknown'}`);
  if (action === 'DELETED') {
    // Atlassian removes the objects of a deleted connection itself; only local state is ours.
    await kvs.delete(CONNECTION_KEY);
    await kvs.delete(STATUS_KEY);
    return { success: true };
  }
  if (!request?.connectionId) return { success: false, message: 'The connection has no id.' };
  await kvs.set(CONNECTION_KEY, { connectionId: request.connectionId, connectedAt: Date.now() });
  // Everything already in the ledger goes to the graph in the background.
  await queue.push({ body: { kind: 'backfill' } });
  return { success: true };
};

/** Asks for the ledger to be sent again, for example after the graph rejected objects. */
export const requestBackfill = async (): Promise<boolean> => {
  if (!(await getConnection())) return false;
  await queue.push({ body: { kind: 'backfill' } });
  return true;
};

/** Called after an ingested event. Does nothing until the connector is connected. */
export const queueGraphSync = async (event: IngestEvent): Promise<void> => {
  try {
    if (!(await getConnection())) return;
    const job: GraphJob =
      event.type === 'code-change'
        ? { kind: 'changes', changeIds: event.commits.map((commit) => changeId(event.repo, commit.commitSha)) }
        : { kind: 'run', repo: event.repo, runId: event.runId };
    await queue.push({ body: job });
  } catch (error) {
    // The ledger is the source of truth; the graph can be filled again with a backfill.
    console.warn(`graph: could not queue a sync: ${error instanceof Error ? error.message : String(error)}`);
  }
};

const siteLink = async (): Promise<LinkTarget> => {
  const cached = await kvs.get<string>(BASE_URL_KEY);
  if (cached) return { baseUrl: cached };
  const info = await callJira<{ baseUrl?: string }>(api.asApp(), route`/rest/api/3/serverInfo`);
  const baseUrl = info.data?.baseUrl?.replace(/\/+$/, '');
  if (!baseUrl) throw new Error(`Jira did not return the site URL (status ${info.status})`);
  await kvs.set(BASE_URL_KEY, baseUrl);
  return { baseUrl };
};

const send = async (connectionId: string, objects: unknown[]): Promise<{ accepted: number; rejected: number; error: string | null }> => {
  let accepted = 0;
  let rejected = 0;
  let error: string | null = null;
  for (let i = 0; i < objects.length; i += BATCH) {
    const batch = objects.slice(i, i + BATCH);
    // The SDK types each object type separately; ours are built to those shapes in graph/objects.ts.
    const response = await graph.setObjects({ connectionId, objects: batch as Parameters<typeof graph.setObjects>[0]['objects'] });
    accepted += response.results?.accepted?.length ?? 0;
    const rejectedNow = response.results?.rejected ?? [];
    rejected += rejectedNow.length;
    if (!response.success) error = response.error ?? 'The graph did not accept the request.';
    if (rejectedNow.length > 0) {
      const first = rejectedNow[0];
      const reason = first?.errors?.map((entry) => entry.message).join('; ') ?? 'no reason given';
      error = `${rejectedNow.length} objects rejected, for example ${first?.key.entityType}: ${reason}`;
    }
  }
  return { accepted, rejected, error };
};

const changeObjects = async (changeIds: readonly string[], link: LinkTarget, now: number): Promise<unknown[]> => {
  const changes = await loadChanges(changeIds);
  if (changes.length === 0) return [];
  const summaries = await getChangeSummaries(changes.map((change) => change.id));
  const firstSeen = new Map<string, number>();
  for (const change of changes) {
    firstSeen.set(change.repo, Math.min(firstSeen.get(change.repo) ?? change.committedAt, change.committedAt));
  }
  return [
    ...[...firstSeen].map(([repo, firstSeenAt]) => repositoryObject({ repo, firstSeenAt }, link, now)),
    ...changes.map((change) =>
      commitObject(
        {
          repo: change.repo,
          commitSha: change.commitSha,
          subject: summaries.get(change.id)?.subject ?? '',
          author: change.author,
          committedAt: change.committedAt,
          paths: change.paths,
          issueKeys: change.issueKeys,
        },
        link,
        now,
      ),
    ),
  ];
};

const runObject = async (
  run: { repo: string; runId: string; commitSha: string; source: string; executedAt: number },
  link: LinkTarget,
  now: number,
): Promise<unknown | null> => {
  const rows = await getRunRows(run.repo, run.runId);
  if (rows.length === 0) return null;
  const results = new Map<string, RunResult>();
  for (const row of rows) results.set(row.testCaseKey, row.result);
  return buildObject(
    {
      ...run,
      results: [...results].map(([testCaseKey, result]) => ({ testCaseKey, result })),
      targetKeys: [...new Set(rows.map((row) => row.targetKey).filter((key) => key !== ''))],
    },
    link,
    now,
  );
};

/** Queue consumer. Throws on unexpected errors so the queue retries the job. */
export const runGraphJob = async (job: GraphJob): Promise<void> => {
  const connection = await getConnection();
  if (!connection) return;
  const now = Date.now();
  const link = await siteLink();

  const objects: unknown[] = [];
  if (job.kind === 'changes') {
    objects.push(...(await changeObjects(job.changeIds, link, now)));
  } else if (job.kind === 'run') {
    const [run] = (await getRecentRuns(BACKFILL_RUNS)).filter((entry) => entry.repo === job.repo && entry.runId === job.runId);
    const object = run ? await runObject(run, link, now) : null;
    if (object) objects.push(...(await changeObjects([changeId(run!.repo, run!.commitSha)], link, now)), object);
  } else {
    objects.push(...(await changeObjects(await getRecentChangeIds(BACKFILL_CHANGES), link, now)));
    for (const run of await getRecentRuns(BACKFILL_RUNS)) {
      const object = await runObject(run, link, now);
      if (object) objects.push(object);
    }
  }
  if (objects.length === 0) return;

  const result = await send(connection.connectionId, objects);
  await kvs.set(STATUS_KEY, { at: now, kind: job.kind, sent: objects.length, ...result });
  const line = `graph: ${job.kind} sent ${objects.length}, accepted ${result.accepted}, rejected ${result.rejected}`;
  if (result.error) console.warn(`${line}: ${result.error}`);
  else console.log(line);
};
