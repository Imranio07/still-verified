import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import {
  BASELINE_COMMIT_SHA,
  baselineCommitsPayload,
  baselineRunPayload,
  DEMO_ITEMS,
  DEMO_LINK_TYPE,
  DEMO_LINKS,
  DEMO_PROJECT_DESCRIPTION,
  DEMO_PROJECT_KEYS,
  DEMO_FOOTER,
  DEMO_PROJECT_NAME,
  DEMO_RELEASE,
  DEMO_REPO,
  DEMO_TYPE_DESCRIPTIONS,
  DEMO_TYPE_NAMES,
  demoDescription,
  KEY_REQUIREMENT_REF,
  KEY_RISK_CONTROL_REF,
  simulatedChange,
  testRunPayload,
  UNIT_CONVERTER_PATHS,
} from '../demo/dataset';
import { ITEM_KINDS } from '../domain/settings';
import type { AppSettings, ItemKind } from '../domain/settings';
import { shortSha } from '../engine/evaluate';
import { adfToText, computeFingerprint } from '../engine/fingerprint';
import { parseIngestRequest } from '../ingest/events';
import { DEMO_STEPS } from '../shared/api';
import { connectReleaseCheck, RELEASE_LABEL } from './releaseCheck';
import type { DemoStep, DemoView } from '../shared/api';
import { purgeDemoRecords } from '../storage/findings';
import { getItemsByKeys, replaceLinksForTestCase } from '../storage/items';
import { purgeRepository } from '../storage/ledger';
import { ActionError } from './actions';
import { ingestEvent } from './ingest';
import type { IngestSummary } from './ingest';
import { callJira, jiraErrorText, textToAdf } from './jira';
import { syncIssue } from './jiraSync';
import { isTarget, recomputeItems } from './recompute';
import { loadSettings, saveSettings } from './settingsStore';

/**
 * Demo mode. Creates the fictional LabAlert project as the signed-in
 * administrator and replays its history through the normal ingestion path.
 * Loading is split into steps, one per resolver call, so each stays well
 * inside the function time limit and the page can show progress.
 */

const STATE_KEY = 'demo-state';
const DEMO_LABEL = 'still-verified-demo';
const KANBAN_TEMPLATE = 'com.pyxis.greenhopper.jira:gh-simplified-kanban-classic';
const PARALLEL_CALLS = 5;

interface DemoState {
  phase: 'loading' | 'ready';
  completedSteps: DemoStep[];
  projectId: string;
  projectKey: string;
  projectName: string;
  /** Null when custom work types could not be used and labels mark the roles. */
  typeIds: Record<ItemKind, string> | null;
  ordinaryTypeId: string;
  linkTypeId: string;
  keysByRef: Record<string, string>;
  lastCommitSha: string;
  runCounter: number;
  lastAction: DemoView['lastAction'];
  releaseKey?: string;
  releaseCheck?: DemoView['releaseCheck'];
}

type Client = ReturnType<typeof api.asUser>;

interface JiraIssueType {
  id: string;
  name?: string;
  untranslatedName?: string;
  subtask?: boolean;
  hierarchyLevel?: number;
  scope?: unknown;
}

interface JiraLinkType {
  id: string;
  name?: string;
}

const sameName = (a: string | undefined, b: string): boolean => (a ?? '').trim().toLowerCase() === b.toLowerCase();

const inBatches = async <T>(items: readonly T[], size: number, work: (item: T) => Promise<void>): Promise<void> => {
  for (let i = 0; i < items.length; i += size) {
    await Promise.all(items.slice(i, i + size).map(work));
  }
};

const loadState = async (): Promise<DemoState | null> => (await kvs.get<DemoState>(STATE_KEY)) ?? null;
const saveState = async (state: DemoState): Promise<void> => {
  await kvs.set(STATE_KEY, state);
};

const targetKeys = (state: DemoState): string[] =>
  DEMO_ITEMS.filter((entry) => entry.kind === 'REQ' || entry.kind === 'RC')
    .map((entry) => state.keysByRef[entry.ref])
    .filter((key): key is string => typeof key === 'string');

const demoCounts = async (state: DemoState): Promise<NonNullable<DemoView['counts']> & { total: number }> => {
  const items = [...(await getItemsByKeys(targetKeys(state))).values()].filter(isTarget);
  return {
    total: items.length,
    verified: items.filter((entry) => entry.status === 'VERIFIED').length,
    stale: items.filter((entry) => entry.status === 'STALE').length,
    unverified: items.filter((entry) => entry.status === 'UNVERIFIED' || entry.status === null).length,
    blocking: items.filter((entry) => entry.blocking).length,
  };
};

const plural = (count: number, singular: string, pluralForm = `${singular}s`): string =>
  `${count} ${count === 1 ? singular : pluralForm}`;

/** "All 14 requirements and risk controls are verified." or "12 of 14 ...". */
const verifiedSentence = (counts: { verified: number; total: number }): string =>
  counts.verified === counts.total
    ? `All ${counts.total} requirements and risk controls are verified.`
    : `${counts.verified} of ${counts.total} requirements and risk controls are verified.`;

export const getDemoView = async (schemaReady: boolean): Promise<DemoView> => {
  const state = await loadState();
  if (!state) {
    return {
      schemaReady,
      phase: 'empty',
      completedSteps: [],
      projectKey: null,
      projectName: null,
      usesLabels: false,
      keyRiskControl: null,
      keyRequirement: null,
      releaseKey: null,
      releaseCheck: null,
      counts: null,
      lastAction: null,
    };
  }
  let counts: DemoView['counts'] = null;
  if (schemaReady && state.phase === 'ready') {
    const { total: _total, ...rest } = await demoCounts(state);
    counts = rest;
  }
  return {
    schemaReady,
    phase: state.phase,
    completedSteps: state.completedSteps,
    projectKey: state.projectKey,
    projectName: state.projectName,
    usesLabels: state.typeIds === null,
    keyRiskControl: state.keysByRef[KEY_RISK_CONTROL_REF] ?? null,
    keyRequirement: state.keysByRef[KEY_REQUIREMENT_REF] ?? null,
    releaseKey: state.releaseKey ?? null,
    releaseCheck: state.releaseCheck ?? null,
    counts,
    lastAction: state.lastAction,
  };
};

// ---------------------------------------------------------------------------
// Step 1: project, work types and link type
// ---------------------------------------------------------------------------

/**
 * System work type icons for the demo types: a document for requirements, a
 * lock for risk controls, a checked screen for test cases and an upward arrow
 * for change requests. Used only when the site offers these system icons.
 */
const DEMO_TYPE_AVATARS: Record<ItemKind, string> = { REQ: '10306', RC: '10323', TC: '10300', CR: '10310' };

/**
 * Gives the demo work types distinct icons. Only types this app created are
 * touched: they carry the app's own description. A type with the same name
 * that the site already had keeps its icon.
 */
const applyDemoIcons = async (client: Client, typeIds: Record<ItemKind, string>): Promise<void> => {
  const system = await callJira<{ system?: Array<{ id: string }> }>(client, route`/rest/api/3/avatar/issuetype/system`);
  const available = new Set((system.data?.system ?? []).map((avatar) => avatar.id));
  for (const kind of ITEM_KINDS) {
    const avatarId = DEMO_TYPE_AVATARS[kind];
    if (!available.has(avatarId)) continue;
    const type = await callJira<{ description?: string; avatarId?: number }>(client, route`/rest/api/3/issuetype/${typeIds[kind]}`);
    if (!type.ok || type.data?.description !== DEMO_TYPE_DESCRIPTIONS[kind] || String(type.data?.avatarId) === avatarId) continue;
    const updated = await callJira(client, route`/rest/api/3/issuetype/${typeIds[kind]}`, {
      method: 'PUT',
      body: { avatarId: Number(avatarId) },
    });
    if (!updated.ok) console.warn(`demo: icon of work type ${typeIds[kind]} not set (status ${updated.status})`);
  }
};

/** Finds or creates the four global work types. Returns null when the site does not allow it. */
const ensureIssueTypes = async (client: Client): Promise<Record<ItemKind, string> | null> => {
  const existing = await callJira<JiraIssueType[]>(client, route`/rest/api/3/issuetype`);
  const global = (Array.isArray(existing.data) ? existing.data : []).filter(
    (type) => type.scope === undefined && type.subtask !== true && (type.hierarchyLevel ?? 0) === 0,
  );
  const ids = {} as Record<ItemKind, string>;
  for (const kind of ITEM_KINDS) {
    const name = DEMO_TYPE_NAMES[kind];
    const found = global.find((type) => sameName(type.untranslatedName ?? type.name, name));
    if (found) {
      ids[kind] = found.id;
      continue;
    }
    const created = await callJira<JiraIssueType>(client, route`/rest/api/3/issuetype`, {
      method: 'POST',
      body: { name, description: DEMO_TYPE_DESCRIPTIONS[kind], hierarchyLevel: 0 },
    });
    if (!created.ok || !created.data?.id) {
      console.warn(`demo: work type "${name}" could not be created (status ${created.status}); using labels instead`);
      return null;
    }
    ids[kind] = created.data.id;
  }
  return ids;
};

const ensureLinkType = async (client: Client): Promise<{ id: string; all: JiraLinkType[] }> => {
  const existing = await callJira<{ issueLinkTypes?: JiraLinkType[] }>(client, route`/rest/api/3/issueLinkType`);
  const all = existing.data?.issueLinkTypes ?? [];
  const found = all.find((type) => sameName(type.name, DEMO_LINK_TYPE.name));
  if (found) return { id: found.id, all };

  const created = await callJira<JiraLinkType>(client, route`/rest/api/3/issueLinkType`, {
    method: 'POST',
    body: DEMO_LINK_TYPE,
  });
  if (created.ok && created.data?.id) return { id: created.data.id, all: [...all, created.data] };

  const fallback = all.find((type) => sameName(type.name, 'Relates')) ?? all[0];
  if (!fallback) {
    throw new ActionError('invalid', 'This site has no link types and the app could not create one. Enable issue linking in Jira settings.');
  }
  console.warn(`demo: link type "${DEMO_LINK_TYPE.name}" could not be created (status ${created.status}); using "${fallback.name}"`);
  return { id: fallback.id, all };
};

const createProject = async (
  client: Client,
  accountId: string,
): Promise<{ id: string; key: string; name: string }> => {
  let lastError = '';
  for (const [index, key] of DEMO_PROJECT_KEYS.entries()) {
    const name = index === 0 ? DEMO_PROJECT_NAME : `${DEMO_PROJECT_NAME} ${key}`;
    const created = await callJira<{ id?: number | string }>(client, route`/rest/api/3/project`, {
      method: 'POST',
      body: {
        key,
        name,
        description: DEMO_PROJECT_DESCRIPTION,
        projectTypeKey: 'software',
        projectTemplateKey: KANBAN_TEMPLATE,
        leadAccountId: accountId,
        assigneeType: 'UNASSIGNED',
      },
    });
    if (created.ok && created.data?.id !== undefined) return { id: String(created.data.id), key, name };
    if (created.status === 401 || created.status === 403) {
      throw new ActionError('forbidden', 'Only Jira administrators can create the demo project.');
    }
    // 400 usually means the key or the name is taken; the next candidate may be free.
    lastError = jiraErrorText(created);
  }
  throw new ActionError('invalid', `The demo project could not be created. ${lastError}`);
};

/** Adds the custom work types to the project's own scheme. False when the project shares the site default scheme. */
const addTypesToProject = async (client: Client, projectId: string, typeIds: Record<ItemKind, string>): Promise<boolean> => {
  const schemes = await callJira<{ values?: Array<{ issueTypeScheme?: { id: string; isDefault?: boolean } }> }>(
    client,
    route`/rest/api/3/issuetypescheme/project?projectId=${projectId}`,
  );
  const scheme = schemes.data?.values?.[0]?.issueTypeScheme;
  // The default scheme is shared with other projects and must not be changed.
  if (!scheme || scheme.isDefault) return false;
  const added = await callJira(client, route`/rest/api/3/issuetypescheme/${scheme.id}/issuetype`, {
    method: 'PUT',
    body: { issueTypeIds: ITEM_KINDS.map((kind) => typeIds[kind]) },
  });
  return added.ok;
};

const findOrdinaryType = async (client: Client, projectId: string, typeIds: Record<ItemKind, string> | null): Promise<string> => {
  const project = await callJira<{ issueTypes?: JiraIssueType[] }>(client, route`/rest/api/3/project/${projectId}`);
  const custom = new Set(typeIds ? Object.values(typeIds) : []);
  const ordinary = (project.data?.issueTypes ?? []).filter(
    (type) => type.subtask !== true && (type.hierarchyLevel ?? 0) === 0 && !custom.has(type.id),
  );
  const chosen = ordinary.find((type) => sameName(type.untranslatedName ?? type.name, 'Task')) ?? ordinary[0];
  if (!chosen) throw new ActionError('invalid', 'The demo project has no ordinary work type such as Task.');
  return chosen.id;
};

const rememberMapping = async (
  settings: AppSettings,
  projectKey: string,
  typeIds: Record<ItemKind, string> | null,
  linkTypeId: string,
  linkTypes: readonly JiraLinkType[],
): Promise<void> => {
  const mapping = structuredClone(settings.mapping);
  if (typeIds) {
    for (const kind of ITEM_KINDS) {
      if (!mapping.issueTypeIds[kind].includes(typeIds[kind])) mapping.issueTypeIds[kind].push(typeIds[kind]);
    }
  }
  if (mapping.verifyLinkTypeIds.length === 0) {
    // Until now links were matched by name. Keep those link types working by id.
    for (const type of linkTypes) {
      if (mapping.verifyLinkTypeNames.some((name) => sameName(type.name, name))) mapping.verifyLinkTypeIds.push(type.id);
    }
  }
  if (!mapping.verifyLinkTypeIds.includes(linkTypeId)) mapping.verifyLinkTypeIds.push(linkTypeId);
  await saveSettings({
    ...settings,
    mapping,
    // LabAlert flags critical results, so the demo project is safety class C.
    projectSafetyClass: { ...settings.projectSafetyClass, [projectKey]: 'C' },
  });
};

const stepPrepare = async (client: Client, accountId: string): Promise<DemoState> => {
  let typeIds = await ensureIssueTypes(client);
  if (typeIds) await applyDemoIcons(client, typeIds);
  const linkType = await ensureLinkType(client);
  const project = await createProject(client, accountId);
  if (typeIds && !(await addTypesToProject(client, project.id, typeIds))) typeIds = null;
  const ordinaryTypeId = await findOrdinaryType(client, project.id, typeIds);
  await rememberMapping(await loadSettings(), project.key, typeIds, linkType.id, linkType.all);
  return {
    phase: 'loading',
    completedSteps: ['prepare'],
    projectId: project.id,
    projectKey: project.key,
    projectName: project.name,
    typeIds,
    ordinaryTypeId,
    linkTypeId: linkType.id,
    keysByRef: {},
    lastCommitSha: BASELINE_COMMIT_SHA,
    runCounter: 0,
    lastAction: null,
  };
};

// ---------------------------------------------------------------------------
// Steps 2 to 5
// ---------------------------------------------------------------------------

const stepItems = async (client: Client, state: DemoState, settings: AppSettings): Promise<void> => {
  const issueUpdates = DEMO_ITEMS.map((entry) => ({
    fields: {
      project: { id: state.projectId },
      issuetype: { id: state.typeIds ? state.typeIds[entry.kind] : state.ordinaryTypeId },
      summary: entry.summary,
      description: textToAdf(demoDescription(entry)),
      // Without custom work types the role label is what marks a requirement, risk control or test case.
      labels: state.typeIds ? [DEMO_LABEL] : [DEMO_LABEL, settings.mapping.labels[entry.kind][0] ?? ''].filter(Boolean),
    },
  }));
  const created = await callJira<{ issues?: Array<{ key?: string }>; errors?: unknown[] }>(
    client,
    route`/rest/api/3/issue/bulk`,
    { method: 'POST', body: { issueUpdates } },
  );
  const issues = created.data?.issues ?? [];
  if (!created.ok || issues.length !== DEMO_ITEMS.length) {
    throw new ActionError('invalid', `The demo work items could not be created. ${jiraErrorText(created)}`);
  }
  DEMO_ITEMS.forEach((entry, index) => {
    const key = issues[index]?.key;
    if (key) state.keysByRef[entry.ref] = key;
  });
};

const stepLinks = async (client: Client, state: DemoState): Promise<void> => {
  let failed = 0;
  await inBatches(DEMO_LINKS, PARALLEL_CALLS, async ([testCaseRef, targetRef]) => {
    // "inward verifies outward": the test case is the inward end.
    const linked = await callJira(client, route`/rest/api/3/issueLink`, {
      method: 'POST',
      body: {
        type: { id: state.linkTypeId },
        inwardIssue: { key: state.keysByRef[testCaseRef] },
        outwardIssue: { key: state.keysByRef[targetRef] },
      },
    });
    if (!linked.ok) failed += 1;
  });
  if (failed > 0) throw new ActionError('invalid', `${failed} links between demo work items could not be created.`);
};

/** Projects the demo work items now, instead of waiting for Jira events to arrive. */
const stepProjection = async (state: DemoState, settings: AppSettings, now: number): Promise<void> => {
  const keysOf = (kinds: readonly ItemKind[]): string[] =>
    DEMO_ITEMS.filter((entry) => kinds.includes(entry.kind)).map((entry) => state.keysByRef[entry.ref] as string);
  // Targets first, so each test case finds what it verifies already projected.
  await inBatches(keysOf(['REQ', 'RC', 'CR']), PARALLEL_CALLS, async (key) => {
    await syncIssue(key, settings, now, false);
  });
  await inBatches(keysOf(['TC']), PARALLEL_CALLS, async (key) => {
    await syncIssue(key, settings, now, false);
  });
  const projected = await getItemsByKeys(Object.values(state.keysByRef));
  if (projected.size !== DEMO_ITEMS.length) {
    throw new ActionError(
      'invalid',
      'The app cannot read all demo work items yet. Jira may still be granting it access to the new project. Wait a minute and continue.',
    );
  }
};

const ingestPayload = async (payload: Record<string, unknown>, now: number): Promise<IngestSummary> => {
  // Same validation and ingestion as a request from a CI system.
  const parsed = parseIngestRequest(
    { method: 'POST', headers: { 'Content-Type': ['application/json'] }, body: JSON.stringify(payload) },
    now,
  );
  if (!parsed.ok) throw new Error(`Demo event was rejected: ${parsed.message}`);
  return ingestEvent(parsed.event, now);
};

/**
 * Writes the "verifies" links of the demo into the projection exactly as the
 * dataset defines them. Jira events for the new work items arrive in any order
 * and may still be in flight; the evidence recorded next must not depend on that.
 */
const settleLinks = async (state: DemoState, now: number): Promise<void> => {
  const targetsByTestCase = new Map<string, string[]>();
  for (const [testCaseRef, targetRef] of DEMO_LINKS) {
    const testCaseKey = state.keysByRef[testCaseRef] as string;
    const list = targetsByTestCase.get(testCaseKey) ?? [];
    list.push(state.keysByRef[targetRef] as string);
    targetsByTestCase.set(testCaseKey, list);
  }
  await inBatches([...targetsByTestCase.entries()], PARALLEL_CALLS, async ([testCaseKey, targets]) => {
    await replaceLinksForTestCase(testCaseKey, targets, now);
  });
};

const stepHistory = async (state: DemoState, now: number): Promise<void> => {
  await ingestPayload(baselineCommitsPayload(state.keysByRef, now), now);
};

/**
 * The release work item and the workflow check that guards it. Safe to repeat:
 * an existing release work item is reused and a connected check is left alone.
 * A failed connection is recorded, not thrown: the rest of the demo works
 * without it, and the Demo tab explains how to add the check by hand.
 */
const ensureReleaseCheck = async (client: Client, state: DemoState): Promise<void> => {
  if (!state.releaseKey) {
    const created = await callJira<{ key?: string }>(client, route`/rest/api/3/issue`, {
      method: 'POST',
      body: {
        fields: {
          project: { id: state.projectId },
          issuetype: { id: state.ordinaryTypeId },
          summary: DEMO_RELEASE.summary,
          description: textToAdf(`${DEMO_RELEASE.description}\n${DEMO_FOOTER}`),
          labels: [DEMO_LABEL, RELEASE_LABEL],
        },
      },
    });
    if (!created.ok || !created.data?.key) {
      throw new ActionError('invalid', `The demo release work item could not be created. ${jiraErrorText(created)}`);
    }
    state.releaseKey = created.data.key;
  }
  const outcome = await connectReleaseCheck(client, state.projectId, state.ordinaryTypeId);
  state.releaseCheck = outcome.connected
    ? { connected: true, workflowName: outcome.workflowName }
    : { connected: false, reason: outcome.reason };
  if (!outcome.connected) console.warn(`demo: release check not connected: ${outcome.reason}`);
};

const stepEvidence = async (state: DemoState, now: number): Promise<void> => {
  await settleLinks(state, now);
  await ingestPayload(baselineRunPayload(state.keysByRef, now), now);
  state.lastCommitSha = BASELINE_COMMIT_SHA;
};

/** Runs the next unfinished loading step. Call again until the phase is `ready`. */
export const continueDemoLoad = async (accountId: string, now: number): Promise<DemoView> => {
  const client = api.asUser();
  let state = await loadState();
  if (state?.phase === 'ready') return getDemoView(true);

  if (!state) {
    state = await stepPrepare(client, accountId);
    await saveState(state);
    return getDemoView(true);
  }

  const next = DEMO_STEPS.find((step) => !state.completedSteps.includes(step));
  const settings = await loadSettings();
  if (next === 'items') await stepItems(client, state, settings);
  if (next === 'links') await stepLinks(client, state);
  if (next === 'projection') await stepProjection(state, settings, now);
  if (next === 'history') await stepHistory(state, now);
  if (next === 'evidence') await stepEvidence(state, now);
  if (next === 'release') await ensureReleaseCheck(client, state);
  if (next) state.completedSteps.push(next);

  if (DEMO_STEPS.every((step) => state.completedSteps.includes(step))) {
    state.phase = 'ready';
    state.lastAction = {
      at: now,
      kind: 'loaded',
      title: 'Demo project loaded',
      detail: `Project ${state.projectKey} has ${DEMO_ITEMS.length} work items and a recorded history of commits and test runs. ${verifiedSentence(await demoCounts(state))}`,
    };
    console.log(`demo: project ${state.projectKey} loaded`);
  }
  await saveState(state);
  return getDemoView(true);
};

// ---------------------------------------------------------------------------
// Simulation and reset
// ---------------------------------------------------------------------------

const readyState = async (): Promise<DemoState> => {
  const state = await loadState();
  if (!state || state.phase !== 'ready') throw new ActionError('invalid', 'Load the demo project first.');
  return state;
};

export const simulateCodeChange = async (now: number): Promise<DemoView> => {
  const state = await readyState();
  const change = simulatedChange(state.keysByRef, now);
  await ingestPayload(change.payload, now);
  state.lastCommitSha = change.commitSha;
  const counts = await demoCounts(state);
  const consequence =
    counts.stale === 0
      ? 'No work item became stale.'
      : `${plural(counts.stale, 'work item is', 'work items are')} now stale, ${plural(counts.blocking, 'blocks', 'block')} a release.`;
  state.lastAction = {
    at: now,
    kind: 'code-change',
    title: 'Code changed after tests passed',
    detail: `Commit ${shortSha(change.commitSha)} changed ${UNIT_CONVERTER_PATHS.join(' and ')}. ${consequence}`,
  };
  await saveState(state);
  return getDemoView(true);
};

export const simulateTestRerun = async (now: number): Promise<DemoView> => {
  const state = await readyState();
  state.runCounter += 1;
  await ingestPayload(testRunPayload(state.keysByRef, state.lastCommitSha, `labalert-ci-${state.runCounter}`, now), now);
  const testCaseCount = DEMO_ITEMS.filter((entry) => entry.kind === 'TC').length;
  state.lastAction = {
    at: now,
    kind: 'test-rerun',
    title: 'Tests re-run, evidence is current',
    detail: `All ${testCaseCount} test cases passed on commit ${shortSha(state.lastCommitSha)}. ${verifiedSentence(await demoCounts(state))}`,
  };
  await saveState(state);
  return getDemoView(true);
};

/** Puts the demo back to its first state: original texts, original history, nothing accepted or requested. */
export const resetDemo = async (now: number): Promise<DemoView> => {
  const state = await readyState();
  const client = api.asUser();
  const settings = await loadSettings();
  const keys = Object.values(state.keysByRef);

  // Restore the text of requirements and risk controls that someone edited.
  const projected = await getItemsByKeys(keys);
  const edited = DEMO_ITEMS.filter((entry) => {
    if (entry.kind !== 'REQ' && entry.kind !== 'RC') return false;
    const original = computeFingerprint({
      summary: entry.summary,
      description: adfToText(textToAdf(demoDescription(entry))),
    });
    return projected.get(state.keysByRef[entry.ref] ?? '')?.fingerprint !== original;
  });
  await inBatches(edited, PARALLEL_CALLS, async (entry) => {
    const key = state.keysByRef[entry.ref] as string;
    await callJira(client, route`/rest/api/3/issue/${key}`, {
      method: 'PUT',
      body: { fields: { summary: entry.summary, description: textToAdf(demoDescription(entry)) } },
    });
    await syncIssue(key, settings, now, false);
  });

  await purgeRepository(DEMO_REPO);
  await purgeDemoRecords(keys, DEMO_REPO);
  await stepHistory(state, now);
  await stepEvidence(state, now);
  await recomputeItems(targetKeys(state), settings, now);
  // Also adds the release work item and check to a demo loaded before they existed.
  await ensureReleaseCheck(client, state);
  // Icons are applied here too, so a demo loaded before icons existed gets them.
  if (state.typeIds) await applyDemoIcons(client, state.typeIds);

  state.runCounter = 0;
  state.lastAction = {
    at: now,
    kind: 'reset',
    title: 'Demo reset',
    detail: `Original texts and history are back, nothing is accepted or requested. ${verifiedSentence(await demoCounts(state))}`,
  };
  await saveState(state);
  console.log(`demo: project ${state.projectKey} reset`);
  return getDemoView(true);
};
