import api, { NeedsAuthenticationError, route, webTrigger } from '@forge/api';
import Resolver from '@forge/resolver';
import { isMappedIssueType, ITEM_KINDS } from './domain/settings';
import type { AppSettings } from './domain/settings';
import { parseIngestRequest, readToken } from './ingest/events';
import type { RejectReason, WebTriggerRequest } from './ingest/events';
import { describeSummary, ingestEvent } from './services/ingest';
import { loadIngestStatus, recordAccepted, recordRejected } from './services/ingestStatus';
import { removeIssue, syncIssue } from './services/jiraSync';
import type { SyncOutcome } from './services/jiraSync';
import { recomputeChangesTaggedWith, recomputeItems } from './services/recompute';
import { isSchemaReady, migrate, requestMigration } from './services/schema';
import { loadSettings } from './services/settingsStore';
import { createToken, getTokenInfo, revokeToken, verifyToken } from './services/tokenStore';
import type { CreatedToken, IngestionView, ResolverResult } from './shared/api';
import { countOpenFindings } from './storage/findings';
import { countItemsByKind, getItemsByIssueId } from './storage/items';
import { countLedger } from './storage/ledger';

const INGEST_WEBTRIGGER_KEY = 'ingest';
/** Name Forge gives the "user has not granted access yet" error. */
const NEEDS_AUTHENTICATION = 'NEEDS_AUTHENTICATION_ERR';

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
      await recordRejected({ at: now, type: parsed.reason, detail: parsed.message });
      return { outputKey: REJECT_OUTPUT[parsed.reason] };
    }

    if (!(await isSchemaReady())) {
      await requestMigration('ingest');
      await recordRejected({ at: now, type: 'not-ready', detail: 'The app database is still being prepared. Send the event again in a minute.' });
      return { outputKey: 'not-ready' };
    }

    const summary = await ingestEvent(parsed.event, now);
    const detail = describeSummary(summary);
    console.log(`ingest: accepted ${summary.type}: ${detail}`);
    await recordAccepted({ at: now, type: summary.type, detail });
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
  issue?: { id?: string; key?: string; fields?: { issuetype?: { name?: string } } };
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
  if (isMappedIssueType(settings.mapping, event.issue?.fields?.issuetype?.name ?? '')) return false;
  if ((await getItemsByIssueId(issueId)).length > 0) return false;
  if (!hasLabelMapping(settings)) return true;
  if (event.eventType !== 'avi:jira:updated:issue') return false;
  const changed = (event.changelog?.items ?? []).map((item) => item.field);
  return !changed.includes('labels');
};

const applyOutcome = async (outcome: SyncOutcome, settings: AppSettings, now: number): Promise<void> => {
  if (outcome.tracedKeysChanged.length > 0) await recomputeChangesTaggedWith(outcome.tracedKeysChanged, settings, now);
  if (outcome.affectedTargets.length > 0) await recomputeItems(outcome.affectedTargets, settings, now);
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

  await applyOutcome(outcome, settings, now);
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

// ---------------------------------------------------------------------------
// Settings page resolvers. The page is a Jira admin page, and every resolver
// checks the caller's permission again instead of relying on the page alone.
// ---------------------------------------------------------------------------

const isJiraAdmin = async (): Promise<boolean> => {
  const response = await api.asUser().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) return false;
  const body = (await response.json()) as { permissions?: { ADMINISTER?: { havePermission?: boolean } } };
  return body.permissions?.ADMINISTER?.havePermission === true;
};

const adminOnly = async <T>(action: () => Promise<T>): Promise<ResolverResult<T>> => {
  try {
    if (!(await isJiraAdmin())) {
      return { ok: false, code: 'forbidden', message: 'Only Jira administrators can manage Still Verified? settings.' };
    }
    return { ok: true, data: await action() };
  } catch (error) {
    // The first call on behalf of a user needs their consent. Forge shows the
    // consent prompt only if this error reaches the platform, so pass it on.
    if (error instanceof NeedsAuthenticationError || (error as { name?: string } | null)?.name === NEEDS_AUTHENTICATION) {
      throw error;
    }
    console.error(`resolver: failed: ${errorText(error)}`);
    return { ok: false, code: 'error', message: 'The request failed. Reload the page and try again.' };
  }
};

const resolver = new Resolver();

resolver.define('getIngestion', () =>
  adminOnly<IngestionView>(async () => {
    const [schemaReady, token, status, webTriggerUrl] = await Promise.all([
      isSchemaReady(),
      getTokenInfo(),
      loadIngestStatus(),
      webTrigger.getUrl(INGEST_WEBTRIGGER_KEY),
    ]);
    if (!schemaReady) await requestMigration('settings-page');

    let counts: IngestionView['counts'] = null;
    if (schemaReady) {
      const [items, ledger, findings] = await Promise.all([countItemsByKind(), countLedger(), countOpenFindings()]);
      counts = {
        requirements: items.REQ,
        riskControls: items.RC,
        testCases: items.TC,
        changeRequests: items.CR,
        commits: ledger.changes,
        testRuns: ledger.verifications,
        openFindings: findings.open,
        blockingFindings: findings.blocking,
      };
    }
    return { schemaReady, webTriggerUrl, token, lastAccepted: status.lastAccepted, lastRejected: status.lastRejected, counts };
  }),
);

resolver.define('createIngestToken', ({ context }) =>
  adminOnly<CreatedToken>(async () => {
    const token = await createToken(String(context.accountId ?? 'unknown'), Date.now());
    console.log('resolver: ingestion token created');
    return { token, hint: token.slice(-4) };
  }),
);

resolver.define('revokeIngestToken', () =>
  adminOnly<{ revoked: true }>(async () => {
    await revokeToken();
    console.log('resolver: ingestion token revoked');
    return { revoked: true };
  }),
);

export const handler = resolver.getDefinitions();
