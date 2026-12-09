import api, { getAppContext, route } from '@forge/api';
import { randomUUID } from 'node:crypto';
import { compareIssueKeys } from '../engine/evaluate';
import { getBlockingTargets, getItemsByIssueId } from '../storage/items';
import { callJira, jiraErrorText } from './jira';
import { isSchemaReady } from './schema';
import { decideTransition } from '../domain/releaseVerdict';
import type { ReleaseFindings, Verdict } from '../domain/releaseVerdict';

/**
 * The release check: a workflow validator that stops a release while
 * verification evidence blocks it. This file gathers the facts; what they
 * mean is decided in domain/releaseVerdict.ts.
 */

export const RELEASE_LABEL = 'sv-release';
export const VALIDATOR_MODULE_KEY = 'release-check';
const LISTED_BLOCKERS = 3;

interface ValidatorArgs {
  issue?: { id?: string; key?: string };
  modifiedFields?: { labels?: string[] | null };
}

/** True or false, or null when the labels cannot be read. Labels changed during the transition count. */
const readIsRelease = async (args: ValidatorArgs): Promise<boolean | null> => {
  let labels: readonly string[] | null | undefined = args.modifiedFields?.labels;
  if (labels === undefined) {
    const issue = await callJira<{ fields?: { labels?: string[] } }>(
      api.asApp(),
      route`/rest/api/3/issue/${args.issue?.id ?? ''}?fields=labels`,
    );
    if (!issue.ok) {
      console.warn(`release-check: labels of ${args.issue?.key ?? 'a work item'} not readable (status ${issue.status})`);
      return null;
    }
    labels = issue.data?.fields?.labels ?? [];
  }
  return (labels ?? []).some((label) => label.toLowerCase() === RELEASE_LABEL);
};

export const checkTransition = async (args: ValidatorArgs): Promise<Verdict> => {
  const issueId = args.issue?.id;
  const issueKey = args.issue?.key;
  if (!issueId || !issueKey) return { result: true };
  const found: ReleaseFindings = {
    issueKey,
    projectKey: issueKey.replace(/-\d+$/, ''),
    isRelease: null,
    selfBlocking: null,
    blockers: null,
    failure: null,
  };
  try {
    found.isRelease = await readIsRelease(args);
    if (!(await isSchemaReady())) {
      found.failure = 'the app database is still being prepared';
      return decideTransition(found);
    }
    const [item] = (await getItemsByIssueId(issueId)).filter((entry) => entry.kind === 'REQ' || entry.kind === 'RC');
    if (item?.blocking) found.selfBlocking = { reason: item.statusReason };
    if (found.isRelease === true) {
      const blockers = await getBlockingTargets(found.projectKey, LISTED_BLOCKERS);
      found.blockers = { keys: [...blockers.keys].sort(compareIssueKeys), total: blockers.total };
    }
  } catch (error) {
    console.error(`release-check: failed for ${issueKey}: ${error instanceof Error ? error.message : String(error)}`);
    found.failure = 'the verification evidence could not be read';
  }
  return decideTransition(found);
};

// ---------------------------------------------------------------------------
// Adding the check to a workflow
// ---------------------------------------------------------------------------

type Client = ReturnType<typeof api.asUser>;

interface WorkflowRule {
  ruleKey?: string;
  parameters?: Record<string, string>;
}

interface WorkflowTransition {
  toStatusReference?: string;
  validators?: WorkflowRule[];
  [field: string]: unknown;
}

interface WorkflowStatusDetails {
  id?: string;
  name?: string;
  statusCategory?: string;
  statusReference?: string;
  description?: string;
}

interface WorkflowDetails {
  id: string;
  name?: string;
  version?: { id: string; versionNumber: number };
  statuses?: Array<{ statusReference?: string; layout?: unknown; properties?: Record<string, string> }>;
  transitions?: WorkflowTransition[];
  startPointLayout?: unknown;
  loopedTransitionContainerLayout?: unknown;
  description?: string;
}

export type ConnectOutcome = { connected: true; workflowName: string; changed: boolean } | { connected: false; reason: string };

const validatorKey = (): string => {
  const context = getAppContext();
  return `ari:cloud:ecosystem::extension/${context.appAri.appId}/${context.environmentAri.environmentId}/static/${VALIDATOR_MODULE_KEY}`;
};

/**
 * Adds the release check to every transition into a "done" status of the
 * workflow that one work type of a project uses. Runs as the signed-in
 * administrator. Safe to repeat: transitions that already have the check are
 * left alone.
 */
export const connectReleaseCheck = async (client: Client, projectId: string, issueTypeId: string): Promise<ConnectOutcome> => {
  const read = await callJira<{ statuses?: WorkflowStatusDetails[]; workflows?: WorkflowDetails[] }>(
    client,
    route`/rest/api/3/workflows`,
    { method: 'POST', body: { projectAndIssueTypes: [{ projectId, issueTypeId }] } },
  );
  const workflow = read.data?.workflows?.[0];
  if (!read.ok || !workflow?.version) {
    return { connected: false, reason: `The project workflow could not be read. ${jiraErrorText(read)}` };
  }
  const statuses = read.data?.statuses ?? [];
  const done = new Set(statuses.filter((status) => status.statusCategory === 'DONE').map((status) => status.statusReference));
  const key = validatorKey();

  let changed = false;
  const transitions = (workflow.transitions ?? []).map((transition) => {
    if (!transition.toStatusReference || !done.has(transition.toStatusReference)) return transition;
    const validators = transition.validators ?? [];
    if (validators.some((rule) => rule.parameters?.key === key)) return transition;
    changed = true;
    return {
      ...transition,
      validators: [
        ...validators,
        { ruleKey: 'forge:expression-validator', parameters: { key, config: '{}', id: randomUUID(), disabled: 'false', tag: '' } },
      ],
    };
  });
  if (done.size === 0) return { connected: false, reason: 'The project workflow has no "done" status.' };
  if (!changed) return { connected: true, workflowName: workflow.name ?? workflow.id, changed: false };

  const updated = await callJira(client, route`/rest/api/3/workflows/update`, {
    method: 'POST',
    body: {
      statuses: statuses.map(({ id, name, statusCategory, statusReference, description }) => ({
        id,
        name,
        statusCategory,
        statusReference,
        description: description ?? '',
      })),
      workflows: [
        {
          id: workflow.id,
          version: workflow.version,
          description: workflow.description ?? '',
          startPointLayout: workflow.startPointLayout,
          loopedTransitionContainerLayout: workflow.loopedTransitionContainerLayout,
          statuses: (workflow.statuses ?? []).map(({ statusReference, layout, properties }) => ({
            statusReference,
            layout,
            properties: properties ?? {},
          })),
          transitions,
          changeSummary: 'Still Verified? release check added to transitions into done.',
        },
      ],
    },
  });
  if (!updated.ok) {
    return { connected: false, reason: `The release check could not be added to the workflow. ${jiraErrorText(updated)}` };
  }
  console.log(`release-check: added to workflow ${workflow.id}`);
  return { connected: true, workflowName: workflow.name ?? workflow.id, changed: true };
};
