import { isMappedIssueType, ITEM_KINDS } from './domain/settings';
import type { AppSettings } from './domain/settings';
import { parseIngestRequest, readToken, repoHint } from './ingest/events';
import type { RejectReason, WebTriggerRequest } from './ingest/events';
import { describeSummary, ingestEvent, summaryStats } from './services/ingest';
import { recordAccepted, recordRejected } from './services/ingestStatus';
import { removeIssue, syncIssue } from './services/jiraSync';
import type { SyncOutcome } from './services/jiraSync';
import { ActionError } from './services/actions';
import {
  analyzeChangeImpact,
  checkFreshness,
  getEvidenceChain,
  listStaleVerifications,
  requestReverificationTool,
  whatDoesThisFileImplement,
} from './services/agentTools';
import type { ToolPayload, ToolResult } from './services/agentTools';
import { onConnectionChange, runGraphJob } from './services/graphSync';
import { checkTransition } from './services/releaseCheck';
import { runResync } from './services/resync';
import type { ResyncScope } from './services/resync';
import { isSchemaReady, migrate, requestMigration } from './services/schema';
import { loadSettings } from './services/settingsStore';
import { applySyncOutcome } from './services/sync';
import { verifyToken } from './services/tokenStore';
import { getItemsByIssueId, getItemsByKeys } from './storage/items';
import { statusLozenge } from './services/issueProperty';

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

// ---------------------------------------------------------------------------
// CI ingestion (static web trigger: the response is one of the fixed outputs
// declared in the manifest, so the app cannot send data out through it).
// ---------------------------------------------------------------------------

type IngestOutput =
  | 'accepted'
  | 'unauthorized'
  | 'invalid'
  | 'too-large'
  | 'method-not-allowed'
  | 'unsupported-media-type'
  | 'not-ready'
  | 'error';

const REJECT_OUTPUT: Record<RejectReason, IngestOutput> = {
  invalid: 'invalid',
  'too-large': 'too-large',
  'method-not-allowed': 'method-not-allowed',
  'unsupported-media-type': 'unsupported-media-type',
};

export const ingest = async (request: WebTriggerRequest): Promise<{ outputKey: IngestOutput }> => {
  const now = Date.now();
  try {
    // Authentication comes first: nothing below runs for an unknown caller.
    const token = readToken(request);
    if (token === null || !(await verifyToken(token))) {
      console.warn('ingest: rejected, missing or wrong token');
      return { outputKey: 'unauthorized' };
    }

    const parsed = parseIngestRequest(request, now);
    if (!parsed.ok) {
      console.warn(`ingest: rejected (${parsed.reason}): ${parsed.message}`);
      await recordRejected({ at: now, type: parsed.reason, detail: parsed.message, repo: repoHint(request) });
      return { outputKey: REJECT_OUTPUT[parsed.reason] };
    }

    if (!(await isSchemaReady())) {
      await requestMigration('ingest');
      await recordRejected({
        at: now,
        type: 'not-ready',
        detail: 'The app database is still being prepared. Send the event again in a minute.',
        repo: parsed.event.repo,
      });
      return { outputKey: 'not-ready' };
    }

    const summary = await ingestEvent(parsed.event, now);
    const detail = describeSummary(summary);
    console.log(`ingest: accepted ${summary.type}: ${detail}`);
    await recordAccepted({ at: now, type: summary.type, detail, stats: summaryStats(summary), repo: summary.repo });
    return { outputKey: 'accepted' };
  } catch (error) {
    console.error(`ingest: failed: ${errorText(error)}`);
    return { outputKey: 'error' };
  }
};

// ---------------------------------------------------------------------------
// Jira events keep the projection of work items current.
// ---------------------------------------------------------------------------

interface JiraEvent {
  eventType?: string;
  issue?: { id?: string; key?: string; fields?: { issuetype?: { id?: string } } };
  changelog?: { items?: Array<{ field?: string }> };
  sourceIssueId?: string;
  destinationIssueId?: string;
}

const hasLabelMapping = (settings: AppSettings): boolean =>
  ITEM_KINDS.some((kind) => settings.mapping.labels[kind].length > 0);

/**
 * Most work items on a site take no part in verification. This skips them
 * without calling Jira when the event cannot have changed their role.
 */
const canSkipIssueEvent = async (event: JiraEvent, settings: AppSettings): Promise<boolean> => {
  const issueId = event.issue?.id;
  if (!issueId) return true;
  if (isMappedIssueType(settings.mapping, event.issue?.fields?.issuetype?.id ?? '')) return false;
  if ((await getItemsByIssueId(issueId)).length > 0) return false;
  if (!hasLabelMapping(settings)) return true;
  if (event.eventType !== 'avi:jira:updated:issue') return false;
  const changed = (event.changelog?.items ?? []).map((item) => item.field);
  return !changed.includes('labels');
};

export const jiraEvent = async (event: JiraEvent): Promise<void> => {
  const now = Date.now();
  if (!(await isSchemaReady())) {
    await requestMigration('jira-event');
    console.warn(`jira-event: ${event.eventType} skipped, the database is not ready yet`);
    return;
  }
  const settings = await loadSettings();
  const outcome: SyncOutcome = { affectedTargets: [], tracedKeysChanged: [] };
  const add = (part: SyncOutcome): void => {
    outcome.affectedTargets.push(...part.affectedTargets);
    outcome.tracedKeysChanged.push(...part.tracedKeysChanged);
  };

  switch (event.eventType) {
    case 'avi:jira:created:issue':
    case 'avi:jira:updated:issue': {
      if (await canSkipIssueEvent(event, settings)) return;
      add(await syncIssue(event.issue?.id as string, settings, now));
      break;
    }
    case 'avi:jira:deleted:issue': {
      if (!event.issue?.id) return;
      add(await removeIssue(event.issue.id, now));
      break;
    }
    case 'avi:jira:created:issuelink':
    case 'avi:jira:deleted:issuelink': {
      // Each end is re-read from Jira, so the link set is always the current one.
      for (const issueId of [event.sourceIssueId, event.destinationIssueId]) {
        if (!issueId) continue;
        const tracked = (await getItemsByIssueId(issueId)).length > 0;
        if (tracked || event.eventType === 'avi:jira:created:issuelink') add(await syncIssue(issueId, settings, now));
      }
      break;
    }
    default:
      return;
  }

  await applySyncOutcome(outcome, settings, now);
  console.log(
    `jira-event: ${event.eventType} ${event.issue?.key ?? ''} re-evaluated ${new Set(outcome.affectedTargets).size} work items`,
  );
};

// ---------------------------------------------------------------------------
// Schema lifecycle.
// ---------------------------------------------------------------------------

/** Installed or upgraded: prepare the database in the background. */
export const lifecycle = async (): Promise<void> => {
  await requestMigration('lifecycle');
};

/** Queue consumer and hourly safety net. Throws on failure so the queue retries. */
export const runMigrations = async (): Promise<void> => {
  await migrate();
};

/** Queue consumer: applies changed rules to everything already tracked. */
export const resync = async (event: { body?: { scope?: ResyncScope } }): Promise<void> => {
  await runResync(event.body?.scope === 'full' ? 'full' : 'evaluate');
};

/**
 * Status next to the Still Verified? section in the right column of the issue
 * view. Jira asks for it when the section is first expanded and after it is
 * collapsed again.
 */
export const contextStatus = async (payload: { extension?: { issue?: { key?: string } } }) => {
  const notEvaluated = { status: { type: 'lozenge', value: { label: 'Not evaluated', type: 'default' } } };
  try {
    const key = payload?.extension?.issue?.key;
    if (!key || !(await isSchemaReady())) return notEvaluated;
    const item = (await getItemsByKeys([key])).get(key);
    if (!item || item.status === null || (item.kind !== 'REQ' && item.kind !== 'RC')) return notEvaluated;
    return { status: { type: 'lozenge', value: statusLozenge(item.status, item.blocking) } };
  } catch (error) {
    console.error(`context-status: failed: ${errorText(error)}`);
    return notEvaluated;
  }
};

/** Workflow validator: the release check. */
export const validateRelease = async (args: Parameters<typeof checkTransition>[0]) => checkTransition(args);

/** Teamwork Graph connector lifecycle, called when an administrator connects or disconnects it. */
export const graphConnectionChange = async (request: Parameters<typeof onConnectionChange>[0]) => onConnectionChange(request);

/** Queue consumer that sends ledger data to the Teamwork Graph. Throws so the queue retries. */
export const graphSync = async (event: { body?: Parameters<typeof runGraphJob>[0] }): Promise<void> => {
  if (event.body) await runGraphJob(event.body);
};

// ---------------------------------------------------------------------------
// Verification Impact Analyst: agent actions and MCP tools.
// ---------------------------------------------------------------------------

type ToolContext = { accountId?: string; principal?: { accountId?: string } };

const tool =
  (name: string, run: (payload: ToolPayload, accountId: string) => Promise<ToolResult>) =>
  async (payload: ToolPayload, context?: ToolContext): Promise<ToolResult> => {
    const accountId = String(context?.accountId ?? context?.principal?.accountId ?? '');
    try {
      const result = await run(payload ?? {}, accountId);
      console.log(`tool ${name}: ${'error' in result ? 'answered with an error' : 'answered'}`);
      return result;
    } catch (error) {
      if (error instanceof ActionError) return { error: error.message };
      console.error(`tool ${name}: failed: ${errorText(error)}`);
      return { error: 'Still Verified? could not answer right now. Try again in a moment.' };
    }
  };

export const toolCheckFreshness = tool('check_freshness', (payload) => checkFreshness(payload));
export const toolEvidenceChain = tool('get_evidence_chain', (payload) => getEvidenceChain(payload));
export const toolListStale = tool('list_stale_verifications', (payload) => listStaleVerifications(payload));
export const toolFileImplements = tool('what_does_this_file_implement', (payload) => whatDoesThisFileImplement(payload));
export const toolChangeImpact = tool('analyze_change_impact', (payload) => analyzeChangeImpact(payload));
export const toolRequestReverification = tool('request_reverification', (payload, accountId) =>
  requestReverificationTool(payload, accountId),
);

export { handler } from './resolvers';
