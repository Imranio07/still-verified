import api, { route } from '@forge/api';
import { isMappedIssueType } from '../domain/settings';
import type { AppSettings } from '../domain/settings';
import { normalizePath } from '../engine/scope';
import type { ScopeRule } from '../engine/types';
import { getReverifyRequests, insertReverifyRequest, insertWaivers, revokeWaivers } from '../storage/findings';
import { getItemsByKeys, replaceScopeRules } from '../storage/items';
import { callJira, jiraErrorText, textToAdf } from './jira';
import { evaluateTargets, isTarget, recomputeItems } from './recompute';

/**
 * Decisions a person records from the work item panel. Each one is checked,
 * stored with who and when, and followed by a recomputation.
 */

export class ActionError extends Error {
  constructor(
    readonly code: 'invalid' | 'forbidden',
    message: string,
  ) {
    super(message);
  }
}

export const RATIONALE_MIN_CHARS = 10;
export const RATIONALE_MAX_CHARS = 2000;
const SCOPE_RULE_LIMIT = 50;
const SCOPE_PATTERN_MAX_CHARS = 500;

const loadTarget = async (issueKey: string) => {
  const item = (await getItemsByKeys([issueKey])).get(issueKey);
  if (!item || !isTarget(item)) {
    throw new ActionError('invalid', `${issueKey} is not tracked as a requirement or risk control.`);
  }
  return item;
};

/** True when the signed-in user may edit the work item. Decisions are recorded only by such users. */
export const canEditIssue = async (issueKey: string): Promise<boolean> => {
  const result = await callJira<{ permissions?: { EDIT_ISSUES?: { havePermission?: boolean } } }>(
    api.asUser(),
    route`/rest/api/3/mypermissions?issueKey=${issueKey}&permissions=EDIT_ISSUES`,
  );
  return result.ok && result.data?.permissions?.EDIT_ISSUES?.havePermission === true;
};

/**
 * Accepts every open finding of the work item with one rationale. The block is
 * lifted, the findings stay visible, and a new cause is not covered.
 */
export const acceptFindings = async (
  issueKey: string,
  rationale: string,
  accountId: string,
  settings: AppSettings,
  now: number,
): Promise<{ accepted: number }> => {
  const text = rationale.trim();
  if (text.length < RATIONALE_MIN_CHARS) {
    throw new ActionError('invalid', `Write a rationale of at least ${RATIONALE_MIN_CHARS} characters.`);
  }
  if (text.length > RATIONALE_MAX_CHARS) {
    throw new ActionError('invalid', `Keep the rationale under ${RATIONALE_MAX_CHARS} characters.`);
  }
  const item = await loadTarget(issueKey);
  const [evaluated] = await evaluateTargets([item], settings);
  const open = (evaluated?.evaluation.findings ?? []).filter((finding) => !finding.waived);
  if (open.length === 0) throw new ActionError('invalid', 'There is nothing to accept: no open finding on this work item.');

  await insertWaivers(
    open.map((finding) => ({
      ruleId: finding.ruleId,
      subjectKey: issueKey,
      causeKey: finding.causeKey,
      rationale: text,
      acceptedBy: accountId,
    })),
    now,
  );
  await recomputeItems([issueKey], settings, now);
  console.log(`action: ${open.length} findings accepted on ${issueKey}`);
  return { accepted: open.length };
};

export const withdrawAcceptance = async (
  issueKey: string,
  accountId: string,
  settings: AppSettings,
  now: number,
): Promise<{ withdrawn: number }> => {
  await loadTarget(issueKey);
  const withdrawn = await revokeWaivers(issueKey, accountId, now);
  await recomputeItems([issueKey], settings, now);
  console.log(`action: acceptance withdrawn on ${issueKey}`);
  return { withdrawn };
};

/** Validates and stores the manual trace scope of a work item. */
export const saveScopeRules = async (
  issueKey: string,
  input: unknown,
  accountId: string,
  settings: AppSettings,
  now: number,
): Promise<{ saved: number }> => {
  await loadTarget(issueKey);
  if (!Array.isArray(input)) throw new ActionError('invalid', 'Scope rules must be a list.');
  if (input.length > SCOPE_RULE_LIMIT) throw new ActionError('invalid', `Use at most ${SCOPE_RULE_LIMIT} scope rules.`);

  const rules: ScopeRule[] = [];
  for (const entry of input) {
    const candidate = entry as Partial<ScopeRule> | null;
    const pattern = typeof candidate?.pattern === 'string' ? normalizePath(candidate.pattern) : '';
    if (pattern === '') continue;
    if (pattern.length > SCOPE_PATTERN_MAX_CHARS || /[\u0000-\u001f]/.test(pattern)) {
      throw new ActionError('invalid', 'A scope rule is too long or contains control characters.');
    }
    const mode = candidate?.mode === 'exclude' ? 'exclude' : 'include';
    if (!rules.some((rule) => rule.pattern === pattern && rule.mode === mode)) rules.push({ pattern, mode, repo: null });
  }
  await replaceScopeRules(issueKey, rules, accountId, now);
  await recomputeItems([issueKey], settings, now);
  console.log(`action: ${rules.length} scope rules saved on ${issueKey}`);
  return { saved: rules.length };
};

interface CreateMetaIssueType {
  id: string;
  name?: string;
  untranslatedName?: string;
  subtask?: boolean;
  hierarchyLevel?: number;
}

/**
 * Creates a linked work item that asks for the test cases to be run again.
 * It is created as the signed-in user, so Jira applies that user's permissions
 * and shows them as the reporter.
 */
/**
 * The newest re-verification work item of this work item that is still open,
 * if any. "Open" means its status is not in the done category; a request whose
 * work item was deleted or cannot be seen does not count.
 */
const findOpenRequest = async (issueKey: string): Promise<string | null> => {
  for (const request of await getReverifyRequests(issueKey, 5)) {
    const result = await callJira<{ fields?: { status?: { statusCategory?: { key?: string } } } }>(
      api.asUser(),
      route`/rest/api/3/issue/${request.issueKey}?fields=status`,
    );
    if (result.ok && result.data?.fields?.status?.statusCategory?.key !== 'done') return request.issueKey;
  }
  return null;
};

export const requestReverification = async (
  issueKey: string,
  accountId: string,
  settings: AppSettings,
  now: number,
): Promise<{ issueKey: string; existing: boolean }> => {
  const item = await loadTarget(issueKey);
  // One open request per work item: a second one would only split the work.
  const open = await findOpenRequest(issueKey);
  if (open !== null) {
    console.log(`action: re-verification of ${issueKey} already open in ${open}`);
    return { issueKey: open, existing: true };
  }
  const [evaluated] = await evaluateTargets([item], settings);
  if (!evaluated) throw new ActionError('invalid', `${issueKey} could not be evaluated.`);
  const client = api.asUser();

  const meta = await callJira<{ issueTypes?: CreateMetaIssueType[] }>(
    client,
    route`/rest/api/3/issue/createmeta/${item.projectKey}/issuetypes`,
  );
  if (!meta.ok) {
    throw new ActionError('forbidden', 'You cannot create work items in this project. Ask a project administrator.');
  }
  // An ordinary work type of this project: not a subtask, not an epic, and not
  // one that Still Verified? treats as a requirement, risk control or test case.
  const ordinary = (meta.data?.issueTypes ?? []).filter(
    (type) => type.subtask !== true && (type.hierarchyLevel ?? 0) === 0 && !isMappedIssueType(settings.mapping, type.id),
  );
  const issueType = ordinary.find((type) => (type.untranslatedName ?? type.name) === 'Task') ?? ordinary[0];
  if (!issueType) {
    throw new ActionError('invalid', 'This project has no ordinary work type (such as Task) for a re-verification request.');
  }

  const testCases = evaluated.evaluation.testCases.filter((pair) => pair.state !== 'VALID').map((pair) => pair.testCaseKey);
  const description = [
    `Verification evidence for ${issueKey} is out of date.`,
    evaluated.evaluation.reason,
    testCases.length > 0 ? `Run again: ${testCases.join(', ')}.` : 'Link a test case and run it.',
    `The status of ${issueKey} updates by itself when the new test results arrive.`,
    'Created by Still Verified?.',
  ].join('\n');

  const created = await callJira<{ key?: string }>(client, route`/rest/api/3/issue`, {
    method: 'POST',
    body: {
      fields: {
        project: { key: item.projectKey },
        issuetype: { id: issueType.id },
        summary: `Re-verify ${issueKey}: ${item.summary}`.slice(0, 250),
        description: textToAdf(description),
      },
    },
  });
  if (!created.ok || !created.data?.key) {
    throw new ActionError('forbidden', `The re-verification work item could not be created. ${jiraErrorText(created)}`);
  }
  const requestKey = created.data.key;

  // The link is helpful but not essential: the request is still valid without it.
  const linkTypes = await callJira<{ issueLinkTypes?: Array<{ id: string; name?: string }> }>(
    client,
    route`/rest/api/3/issueLinkType`,
  );
  const linkType =
    (linkTypes.data?.issueLinkTypes ?? []).find((type) => type.name === 'Relates') ?? linkTypes.data?.issueLinkTypes?.[0];
  if (linkType) {
    const linked = await callJira(client, route`/rest/api/3/issueLink`, {
      method: 'POST',
      body: { type: { id: linkType.id }, inwardIssue: { key: requestKey }, outwardIssue: { key: issueKey } },
    });
    if (!linked.ok) console.warn(`action: re-verification ${requestKey} created but not linked (status ${linked.status})`);
  }

  await insertReverifyRequest({ targetKey: issueKey, issueKey: requestKey, requestedBy: accountId, requestedAt: now });
  console.log(`action: re-verification ${requestKey} requested for ${issueKey}`);
  return { issueKey: requestKey, existing: false };
};
