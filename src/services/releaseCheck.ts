import api, { getAppContext, route } from '@forge/api';
import { randomUUID } from 'node:crypto';
import { compareIssueKeys } from '../engine/evaluate';
import { getBlockingTargets, getItemsByIssueId } from '../storage/items';
import { callJira, jiraErrorText } from './jira';
import { isSchemaReady } from './schema';

/**
 * The release check: a workflow validator that stops a release while
 * verification evidence blocks it.
 *
 *   - A work item labelled sv-release cannot move on while any requirement or
 *     risk control in its project blocks a release.
 *   - A requirement or risk control that blocks a release cannot move on itself.
 *
 * Every other work item passes. Blocking follows the safety class rules, and
 * accepted findings do not block.
 */

export const RELEASE_LABEL = 'sv-release';
export const VALIDATOR_MODULE_KEY = 'release-check';
const LISTED_BLOCKERS = 3;

interface ValidatorArgs {
  issue?: { id?: string; key?: string };
  modifiedFields?: { labels?: string[] | null };
}

type Verdict = { result: true } | { result: false; errorMessage: string };

const isReleaseItem = async (args: ValidatorArgs): Promise<boolean> => {
  let labels: readonly string[] | null | undefined = args.modifiedFields?.labels;
  if (labels === undefined) {
    const issue = await callJira<{ fields?: { labels?: string[] } }>(
      api.asApp(),
      route`/rest/api/3/issue/${args.issue?.id ?? ''}?fields=labels`,
    );
    if (!issue.ok) throw new Error(`Jira answered ${issue.status} when reading labels`);
    labels = issue.data?.fields?.labels ?? [];
  }
  return (labels ?? []).some((label) => label.toLowerCase() === RELEASE_LABEL);
};

export const checkTransition = async (args: ValidatorArgs): Promise<Verdict> => {
  const issueId = args.issue?.id;
  const issueKey = args.issue?.key;
  if (!issueId || !issueKey) return { result: true };
  try {
    // Until the database is ready nothing has been evaluated, so nothing can block.
    if (!(await isSchemaReady())) return { result: true };

    const [item] = (await getItemsByIssueId(issueId)).filter((entry) => entry.kind === 'REQ' || entry.kind === 'RC');
    if (item?.blocking) {
      return {
        result: false,
        errorMessage:
          `Still Verified?: ${item.issueKey} blocks a release. ${item.statusReason ?? ''} ` +
          'Open Still Verified? on this work item to request re-verification or to accept the findings with a rationale.',
      };
    }

    if (!(await isReleaseItem(args))) return { result: true };
    const projectKey = issueKey.replace(/-\d+$/, '');
    const blockers = await getBlockingTargets(projectKey, LISTED_BLOCKERS);
    if (blockers.total === 0) return { result: true };
    const listed = [...blockers.keys].sort(compareIssueKeys).join(', ');
    const more = blockers.total > blockers.keys.length ? ` and ${blockers.total - blockers.keys.length} more` : '';
    return {
      result: false,
      errorMessage:
        `Still Verified?: ${blockers.total === 1 ? '1 work item blocks' : `${blockers.total} work items block`} this release: ` +
        `${listed}${more}. See Release readiness in project ${projectKey}.`,
    };
  } catch (error) {
    console.error(`release-check: failed for ${issueKey}: ${error instanceof Error ? error.message : String(error)}`);
    // Failing closed would stop every transition in the project; this check is an early warning, not a gate of record.
    return { result: true };
  }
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
