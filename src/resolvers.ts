import api, { route, webTrigger } from '@forge/api';
import Resolver from '@forge/resolver';
import { canBrowseProject, canEditIssue, issueAccess } from './services/access';
import {
  acceptFindings,
  ActionError,
  requestReverification,
  saveScopeRules,
  withdrawAcceptance,
} from './services/actions';
import { continueDemoLoad, getDemoView, resetDemo, simulateCodeChange, simulateTestRerun } from './services/demo';
import { dismissRejected, loadIngestStatus, outcomeRepo } from './services/ingestStatus';
import { callJira, isConsentError } from './services/jira';
import { getResyncStatus, requestResync } from './services/resync';
import { isSchemaReady, requestMigration } from './services/schema';
import { loadSettings, saveSettings } from './services/settingsStore';
import { getGraphStatus, requestBackfill } from './services/graphSync';
import { getRepositories, removeRepositoryData } from './services/repositories';
import { echoGraph, getQueryKey, readGraphEvidence, saveQueryKey } from './services/twgRead';
import type { EvidenceRead } from './services/twgRead';
import { refreshIssue } from './services/sync';
import { createToken, getTokenInfo, revokeToken } from './services/tokenStore';
import { buildPanelView, buildReadinessView } from './services/views';
import type {
  CreatedToken,
  DemoView,
  GraphDiagnosticsView,
  GraphEvidenceView,
  GraphTestView,
  IngestionView,
  PanelView,
  ReadinessView,
  ResolverResult,
  RulesSettings,
  RulesView,
} from './shared/api';
import { countOpenFindings } from './storage/findings';
import { countItemsByKind, getItemsByKeys, getTrackedProjectKeys } from './storage/items';
import { countLedger } from './storage/ledger';

/**
 * Resolvers for the three screens. Work item and project keys always come from
 * the Forge context, never from the request payload, so a caller cannot ask
 * about a work item other than the one Jira is showing them.
 */

const INGEST_WEBTRIGGER_KEY = 'ingest';

interface ResolverContext {
  accountId?: string;
  cloudId?: string;
  extension?: {
    issue?: { key?: string; id?: string };
    project?: { key?: string };
  };
}

interface ResolverRequest {
  payload?: Record<string, unknown>;
  context: ResolverContext;
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Turns expected problems into messages the screen can show, and lets Forge handle the consent prompt. */
const guarded = async <T>(action: () => Promise<T>): Promise<ResolverResult<T>> => {
  try {
    return { ok: true, data: await action() };
  } catch (error) {
    // The first call on behalf of a user needs their consent. Forge shows the
    // prompt only if this error reaches the platform.
    if (isConsentError(error)) throw error;
    if (error instanceof ActionError) return { ok: false, code: error.code, message: error.message };
    console.error(`resolver: failed: ${errorText(error)}`);
    return { ok: false, code: 'error', message: 'The request failed. Try again in a moment.' };
  }
};

const requireSchema = async (): Promise<void> => {
  if (await isSchemaReady()) return;
  await requestMigration('resolver');
  throw new ActionError('invalid', 'The app database is being prepared. This takes less than a minute: try again shortly.');
};

const accountIdOf = (context: ResolverContext): string => String(context.accountId ?? 'unknown');

// ---------------------------------------------------------------------------
// Settings page (Jira administrators only)
// ---------------------------------------------------------------------------

const isJiraAdmin = async (): Promise<boolean> => {
  const result = await callJira<{ permissions?: { ADMINISTER?: { havePermission?: boolean } } }>(
    api.asUser(),
    route`/rest/api/3/mypermissions?permissions=ADMINISTER`,
  );
  return result.ok && result.data?.permissions?.ADMINISTER?.havePermission === true;
};

/** The settings page is an admin page, and every resolver still checks the caller's permission itself. */
const adminOnly = <T>(action: () => Promise<T>): Promise<ResolverResult<T>> =>
  guarded(async () => {
    if (!(await isJiraAdmin())) {
      throw new ActionError('forbidden', 'Only Jira administrators can manage Still Verified? settings.');
    }
    return action();
  });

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
    let repositories: IngestionView['repositories'] = [];
    if (schemaReady) {
      repositories = await getRepositories();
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
    // An accepted event of a repository whose data was removed describes data that no longer exists.
    const accepted = status.lastAccepted;
    const acceptedRepo = accepted ? outcomeRepo(accepted) : null;
    const showAccepted = accepted !== null && (acceptedRepo === null || repositories.some((entry) => entry.repo === acceptedRepo));
    return {
      schemaReady,
      repositories,
      webTriggerUrl,
      token,
      lastAccepted: showAccepted ? accepted : null,
      lastRejected: status.lastRejected,
      counts,
    };
  }),
);

resolver.define('createIngestToken', ({ context }: ResolverRequest) =>
  adminOnly<CreatedToken>(async () => {
    const token = await createToken(accountIdOf(context), Date.now());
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

resolver.define('dismissRejected', () =>
  adminOnly<{ dismissed: true }>(async () => {
    await dismissRejected();
    return { dismissed: true };
  }),
);

resolver.define('removeRepository', ({ payload }: ResolverRequest) =>
  adminOnly<{ repo: string; reevaluated: number }>(async () => {
    await requireSchema();
    return removeRepositoryData(payload?.repo, Date.now());
  }),
);

resolver.define('getDemo', () =>
  adminOnly<DemoView>(async () => {
    const schemaReady = await isSchemaReady();
    if (!schemaReady) await requestMigration('settings-page');
    return getDemoView(schemaReady);
  }),
);

resolver.define('demoContinue', ({ context }: ResolverRequest) =>
  adminOnly<DemoView>(async () => {
    await requireSchema();
    return continueDemoLoad(accountIdOf(context), Date.now());
  }),
);

resolver.define('demoSimulateChange', () =>
  adminOnly<DemoView>(async () => {
    await requireSchema();
    return simulateCodeChange(Date.now());
  }),
);

resolver.define('demoSimulateRerun', () =>
  adminOnly<DemoView>(async () => {
    await requireSchema();
    return simulateTestRerun(Date.now());
  }),
);

resolver.define('demoReset', () =>
  adminOnly<DemoView>(async () => {
    await requireSchema();
    return resetDemo(Date.now());
  }),
);

const buildRulesView = async (): Promise<RulesView> => {
  const client = api.asUser();
  const [settings, issueTypes, linkTypes, schemaReady, resync] = await Promise.all([
    loadSettings(),
    callJira<Array<{ id: string; name?: string; subtask?: boolean; scope?: { project?: { id?: string } } }>>(
      client,
      route`/rest/api/3/issuetype`,
    ),
    callJira<{ issueLinkTypes?: Array<{ id: string; name?: string }> }>(client, route`/rest/api/3/issueLinkType`),
    isSchemaReady(),
    getResyncStatus(),
  ]);
  return {
    settings: {
      issueTypeIds: settings.mapping.issueTypeIds,
      labels: settings.mapping.labels,
      verifyLinkTypeIds: settings.mapping.verifyLinkTypeIds,
      severityTable: settings.severityTable,
      defaultSafetyClass: settings.defaultSafetyClass,
      projectSafetyClass: settings.projectSafetyClass,
    },
    issueTypes: (Array.isArray(issueTypes.data) ? issueTypes.data : [])
      .filter((type) => type.subtask !== true)
      .map((type) => ({
        id: type.id,
        // A team-managed project has its own copy of each work type; the project id tells them apart.
        name: type.scope?.project?.id ? `${type.name ?? type.id} (project ${type.scope.project.id})` : (type.name ?? type.id),
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    linkTypes: (linkTypes.data?.issueLinkTypes ?? []).map((type) => ({ id: type.id, name: type.name ?? type.id })),
    projects: schemaReady ? await getTrackedProjectKeys() : [],
    resync: {
      state: resync.state,
      requestedAt: resync.requestedAt,
      finishedAt: resync.finishedAt,
      workItemsRead: resync.workItemsRead,
      workItemsEvaluated: resync.workItemsEvaluated,
      message: resync.message,
    },
  };
};

resolver.define('getRules', () => adminOnly<RulesView>(buildRulesView));

resolver.define('saveRules', ({ payload }: ResolverRequest) =>
  adminOnly<RulesView>(async () => {
    await requireSchema();
    const input = (payload?.settings ?? {}) as Partial<RulesSettings>;
    const current = await loadSettings();
    // Everything is validated again on the way in; unknown or damaged values fall back to what was stored.
    const saved = await saveSettings({
      ...current,
      mapping: {
        ...current.mapping,
        issueTypeIds: input.issueTypeIds ?? current.mapping.issueTypeIds,
        labels: input.labels ?? current.mapping.labels,
        verifyLinkTypeIds: input.verifyLinkTypeIds ?? current.mapping.verifyLinkTypeIds,
      },
      severityTable: input.severityTable ?? current.severityTable,
      defaultSafetyClass: input.defaultSafetyClass ?? current.defaultSafetyClass,
      projectSafetyClass: input.projectSafetyClass ?? current.projectSafetyClass,
    });
    const mappingChanged = JSON.stringify(saved.mapping) !== JSON.stringify(current.mapping);
    await requestResync(mappingChanged ? 'full' : 'evaluate', Date.now());
    console.log(`resolver: rules saved, ${mappingChanged ? 'mapping changed' : 'mapping unchanged'}`);
    return buildRulesView();
  }),
);

// ---------------------------------------------------------------------------
// Teamwork Graph diagnostics (settings)
// ---------------------------------------------------------------------------

const toEvidenceView = (read: EvidenceRead): GraphEvidenceView => {
  if (read.state === 'ok') return { state: 'ok', items: read.items, readAt: read.readAt };
  if (read.state === 'not-configured') return { state: 'not-configured' };
  return {
    state: 'error',
    message: read.retryable
      ? 'The Teamwork Graph is busy right now. Try again in a minute.'
      : `The Teamwork Graph refused the request (${read.code}).`,
  };
};

const buildGraphDiagnostics = async (): Promise<GraphDiagnosticsView> => {
  const [schemaReady, status, query] = await Promise.all([isSchemaReady(), getGraphStatus(), getQueryKey()]);
  return {
    schemaReady,
    connector: status,
    query: { key: query?.key ?? null, source: query?.source ?? null },
  };
};

resolver.define('getGraphDiagnostics', () => adminOnly<GraphDiagnosticsView>(buildGraphDiagnostics));

resolver.define('saveGraphQueryKey', ({ payload }: ResolverRequest) =>
  adminOnly<GraphDiagnosticsView>(async () => {
    if (!(await saveQueryKey(payload?.key))) {
      throw new ActionError('invalid', 'A query key looks like 8-4-4-4-12 hexadecimal characters, as TWG Labs shows it.');
    }
    return buildGraphDiagnostics();
  }),
);

resolver.define('resendToGraph', () =>
  adminOnly<{ queued: boolean }>(async () => {
    await requireSchema();
    const queued = await requestBackfill();
    if (!queued) throw new ActionError('invalid', 'Connect the Still Verified? connector in Atlassian Administration first.');
    return { queued };
  }),
);

resolver.define('testGraphRead', ({ payload, context }: ResolverRequest) =>
  adminOnly<GraphTestView>(async () => {
    const issueKey = String(payload?.issueKey ?? '').trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]{1,9}-[1-9][0-9]{0,8}$/.test(issueKey)) {
      throw new ActionError('invalid', 'Enter a work item key such as LAB-11.');
    }
    const issue = await callJira<{ id?: string }>(api.asUser(), route`/rest/api/3/issue/${issueKey}?fields=summary`);
    if (!issue.ok || !issue.data?.id) throw new ActionError('invalid', `You cannot see ${issueKey}, or it does not exist.`);
    const echo = await echoGraph();
    const read = await readGraphEvidence(String(context.cloudId ?? ''), issue.data.id, accountIdOf(context), { fresh: true });
    return { echo, issueKey, read: toEvidenceView(read) };
  }),
);

// ---------------------------------------------------------------------------
// Work item panel
// ---------------------------------------------------------------------------

resolver.define('getGraphEvidence', ({ context }: ResolverRequest) =>
  guarded<GraphEvidenceView>(async () => {
    const issueId = context.extension?.issue?.id;
    if (!issueId || !context.cloudId) throw new ActionError('invalid', 'This screen must be opened from a work item.');
    return toEvidenceView(await readGraphEvidence(context.cloudId, issueId, accountIdOf(context)));
  }),
);

const issueKeyOf = (context: ResolverContext): string => {
  const key = context.extension?.issue?.key;
  if (!key) throw new ActionError('invalid', 'This screen must be opened from a work item.');
  return key;
};

resolver.define('getPanel', ({ context }: ResolverRequest) =>
  guarded<PanelView>(async () => {
    const issueKey = issueKeyOf(context);
    // The app reads its own tables as the app, so it first asks Jira whether this user may see the work item.
    const access = await issueAccess(issueKey);
    if (!access.browse) throw new ActionError('forbidden', 'You do not have permission to see this work item.');
    if (!(await isSchemaReady())) {
      await requestMigration('panel');
      return { state: 'not-ready' };
    }
    const settings = await loadSettings();
    // A work item that existed before the app was installed has produced no
    // event yet. Reading it once here brings it into the projection.
    if (!(await getItemsByKeys([issueKey])).has(issueKey)) await refreshIssue(issueKey, settings, Date.now());
    return buildPanelView(issueKey, settings, access.edit);
  }),
);

/** Decisions change what blocks a release, so only people who may edit the work item can record them. */
const editorOnly = <T>(context: ResolverContext, action: (issueKey: string) => Promise<T>): Promise<ResolverResult<T>> =>
  guarded(async () => {
    const issueKey = issueKeyOf(context);
    await requireSchema();
    if (!(await canEditIssue(issueKey))) {
      throw new ActionError('forbidden', 'You need permission to edit this work item to do that.');
    }
    return action(issueKey);
  });

resolver.define('acceptFindings', ({ payload, context }: ResolverRequest) =>
  editorOnly(context, async (issueKey) =>
    acceptFindings(issueKey, String(payload?.rationale ?? ''), accountIdOf(context), await loadSettings(), Date.now()),
  ),
);

resolver.define('withdrawAcceptance', ({ context }: ResolverRequest) =>
  editorOnly(context, async (issueKey) => withdrawAcceptance(issueKey, accountIdOf(context), await loadSettings(), Date.now())),
);

resolver.define('requestReverification', ({ context }: ResolverRequest) =>
  editorOnly(context, async (issueKey) =>
    requestReverification(issueKey, accountIdOf(context), await loadSettings(), Date.now()),
  ),
);

resolver.define('saveScope', ({ payload, context }: ResolverRequest) =>
  editorOnly(context, async (issueKey) =>
    saveScopeRules(issueKey, payload?.rules, accountIdOf(context), await loadSettings(), Date.now()),
  ),
);

// ---------------------------------------------------------------------------
// Release readiness (project page)
// ---------------------------------------------------------------------------

resolver.define('getReadiness', ({ context }: ResolverRequest) =>
  guarded<ReadinessView>(async () => {
    const projectKey = context.extension?.project?.key;
    if (!projectKey) throw new ActionError('invalid', 'This screen must be opened from a project.');
    if (!(await canBrowseProject(projectKey))) {
      throw new ActionError('forbidden', 'You do not have permission to see this project.');
    }
    if (!(await isSchemaReady())) {
      await requestMigration('readiness');
      return { schemaReady: false, projectKey, items: [], truncated: false, totalItems: 0, untracedCommits: [] };
    }
    return buildReadinessView(projectKey, await loadSettings());
  }),
);

export const handler = resolver.getDefinitions();
