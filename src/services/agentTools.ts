import api, { route } from '@forge/api';
import { isInScope, normalizePath, pathMatchesPattern } from '../engine/scope';
import type { TraceScope } from '../engine/scope';
import { compareIssueKeys } from '../engine/evaluate';
import type { ItemView } from '../shared/api';
import { getLatestReverifyRequests } from '../storage/findings';
import {
  getAllIncludeRules,
  getItemsByKeys,
  getTargetsForTestCases,
  getTrackedProjectKeys,
  getUnverifiedTargets,
} from '../storage/items';
import type { TraceItemRecord } from '../storage/items';
import { findChangeIdsByShaPrefix, getChangeSummaries, getIssueKeysTaggedOnPaths, getIssueKeysTaggedUnderPrefix, loadChanges } from '../storage/ledger';
import { ActionError, canEditIssue, requestReverification } from './actions';
import { callJira } from './jira';
import { evaluateTargets, findItemsAffectedByChanges, isTarget } from './recompute';
import { isSchemaReady } from './schema';
import { loadSettings } from './settingsStore';
import { buildItemViews } from './views';

/**
 * The tools of the Verification Impact Analyst agent, also exposed to coding
 * agents through MCP. They answer from the ledger and the rule engine only:
 * the agent explains, the deterministic engine decides. Every tool checks that
 * the person asking may see the work items or projects it reports on.
 */

const ISSUE_KEY = /^[A-Z][A-Z0-9_]{1,9}-[1-9][0-9]{0,8}$/;
const PROJECT_KEY = /^[A-Z][A-Z0-9_]{1,9}$/;
const SHA_PREFIX = /^[0-9a-f]{7,64}$/i;
const LIST_LIMIT = 50;
const FILE_LIMIT = 10;

export const DISCLAIMER =
  'Statuses come from deterministic rules over recorded commits and test runs. Still Verified? is an early-warning layer, not a compliance record.';

export interface ToolPayload {
  issueKey?: unknown;
  projectKey?: unknown;
  path?: unknown;
  repo?: unknown;
  commit?: unknown;
  context?: { jira?: { issueKey?: unknown; projectKey?: unknown } };
}

export type ToolResult = Record<string, unknown>;

const short = (sha: string): string => sha.slice(0, 7);

const fail = (message: string): ToolResult => ({ error: message });

const requireReady = async (): Promise<void> => {
  if (!(await isSchemaReady())) throw new ActionError('invalid', 'Still Verified? is still preparing its database. Try again in a minute.');
};

/** The key the user gave, or the work item they are looking at. Inputs come from a language model, so both are checked. */
const issueKeyFrom = (payload: ToolPayload): string | null => {
  const given = typeof payload.issueKey === 'string' ? payload.issueKey.trim().toUpperCase() : '';
  if (ISSUE_KEY.test(given)) return given;
  const fromContext = payload.context?.jira?.issueKey;
  return typeof fromContext === 'string' && ISSUE_KEY.test(fromContext) ? fromContext : null;
};

const canBrowseIssue = async (issueKey: string): Promise<boolean> => {
  const result = await callJira(api.asUser(), route`/rest/api/3/issue/${issueKey}?fields=summary`);
  return result.ok;
};

const canBrowseProject = async (projectKey: string): Promise<boolean> => {
  const result = await callJira<{ permissions?: { BROWSE_PROJECTS?: { havePermission?: boolean } } }>(
    api.asUser(),
    route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=BROWSE_PROJECTS`,
  );
  return result.ok && result.data?.permissions?.BROWSE_PROJECTS?.havePermission === true;
};

const visibleOnly = async (items: readonly TraceItemRecord[]): Promise<TraceItemRecord[]> => {
  const projects = [...new Set(items.map((item) => item.projectKey))];
  const allowed = new Set<string>();
  for (const projectKey of projects) if (await canBrowseProject(projectKey)) allowed.add(projectKey);
  return items.filter((item) => allowed.has(item.projectKey));
};

const describeItem = (view: ItemView) => ({
  issueKey: view.key,
  summary: view.summary,
  type: view.role === 'RC' ? 'risk control' : 'requirement',
  safetyClass: view.safetyClass,
  status: view.status.toLowerCase(),
  blocksRelease: view.blocking,
  headline: view.headline,
});

const evaluateViews = async (items: readonly TraceItemRecord[]): Promise<ItemView[]> =>
  buildItemViews(await evaluateTargets(items.filter(isTarget), await loadSettings()));

/** For a test case: what it verifies. For anything else untracked: say so plainly. */
const untracked = async (issueKey: string, item: TraceItemRecord | undefined): Promise<ToolResult> => {
  if (item?.kind === 'TC') {
    const targets = (await getTargetsForTestCases([issueKey])).get(issueKey) ?? [];
    const records = [...(await getItemsByKeys(targets)).values()].filter(isTarget);
    return {
      issueKey,
      tracked: true,
      type: 'test case',
      verifies: records.map((record) => ({ issueKey: record.issueKey, summary: record.summary, status: record.status?.toLowerCase() ?? 'not evaluated' })),
      note: 'Verification status belongs to the requirements and risk controls this test case verifies.',
    };
  }
  return {
    issueKey,
    tracked: false,
    message: `${issueKey} is not tracked by Still Verified?: it is not a requirement, risk control or test case.`,
  };
};

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

export const checkFreshness = async (payload: ToolPayload): Promise<ToolResult> => {
  const issueKey = issueKeyFrom(payload);
  if (!issueKey) return fail('Give a work item key such as LAB-11.');
  await requireReady();
  if (!(await canBrowseIssue(issueKey))) return fail(`${issueKey} does not exist or you cannot see it.`);
  const item = (await getItemsByKeys([issueKey])).get(issueKey);
  if (!item || !isTarget(item)) return untracked(issueKey, item);
  const [view] = await evaluateViews([item]);
  if (!view) return fail(`${issueKey} could not be evaluated.`);
  const valid = view.testCases.filter((testCase) => testCase.state === 'VALID').length;
  return {
    ...describeItem(view),
    testCases: `${valid} of ${view.testCases.length} linked test cases have valid evidence`,
    explanation: view.status === 'VERIFIED' ? view.reason : (view.findings[0]?.explanation ?? view.reason),
    note: DISCLAIMER,
  };
};

export const getEvidenceChain = async (payload: ToolPayload): Promise<ToolResult> => {
  const issueKey = issueKeyFrom(payload);
  if (!issueKey) return fail('Give a work item key such as LAB-11.');
  await requireReady();
  if (!(await canBrowseIssue(issueKey))) return fail(`${issueKey} does not exist or you cannot see it.`);
  const item = (await getItemsByKeys([issueKey])).get(issueKey);
  if (!item || !isTarget(item)) return untracked(issueKey, item);

  const settings = await loadSettings();
  const [evaluated] = await evaluateTargets([item], settings);
  const [view] = evaluated ? await buildItemViews([evaluated]) : [];
  if (!view || !evaluated) return fail(`${issueKey} could not be evaluated.`);
  const request = (await getLatestReverifyRequests([issueKey])).get(issueKey);

  return {
    ...describeItem(view),
    findings: view.findings.map((finding) => ({
      rule: finding.ruleName,
      severity: finding.waiver ? 'accepted' : finding.severity,
      explanation: finding.explanation,
      affectsTests: finding.testCaseKeys,
      note: finding.note,
      acceptedRationale: finding.waiver?.rationale ?? null,
      commits: finding.commits.map((commit) => ({
        commit: short(commit.commitSha),
        repo: commit.repo,
        subject: commit.subject,
        author: commit.author,
        committedAt: new Date(commit.committedAt).toISOString(),
        files: commit.paths.slice(0, FILE_LIMIT),
      })),
    })),
    testCases: view.testCases.map((testCase) => ({
      issueKey: testCase.key,
      summary: testCase.summary,
      evidence: testCase.state.toLowerCase().replace('_', ' '),
      latestRun: testCase.latest
        ? {
            result: testCase.latest.result,
            commit: short(testCase.latest.commitSha),
            at: new Date(testCase.latest.executedAt).toISOString(),
            runId: testCase.latest.runId,
          }
        : null,
    })),
    codeScope: {
      filesFromCommits: evaluated.inferredScope.slice(0, 30).map((entry) => `${entry.repo}: ${entry.path}`),
      manualRules: evaluated.scopeRules.map((rule) => `${rule.mode} ${rule.pattern}`),
    },
    reverificationRequestedIn: request?.issueKey ?? null,
    note: DISCLAIMER,
  };
};

export const listStaleVerifications = async (payload: ToolPayload): Promise<ToolResult> => {
  await requireReady();
  const given = typeof payload.projectKey === 'string' ? payload.projectKey.trim().toUpperCase() : '';
  const fromContext = typeof payload.context?.jira?.projectKey === 'string' ? payload.context.jira.projectKey : '';
  const fromIssue = issueKeyFrom(payload)?.replace(/-\d+$/, '') ?? '';
  const projectKey = [given, fromContext, fromIssue].find((key) => PROJECT_KEY.test(key)) ?? null;

  const projects = projectKey ? [projectKey] : await getTrackedProjectKeys();
  const items = await visibleOnly(await getUnverifiedTargets(projects, LIST_LIMIT));
  const sorted = [...items].sort((a, b) => Number(b.blocking) - Number(a.blocking) || compareIssueKeys(a.issueKey, b.issueKey));
  return {
    scope: projectKey ? `project ${projectKey}` : 'all projects you can see',
    count: sorted.length,
    items: sorted.map((item) => ({
      issueKey: item.issueKey,
      summary: item.summary,
      type: item.kind === 'RC' ? 'risk control' : 'requirement',
      status: item.status?.toLowerCase() ?? 'not evaluated',
      blocksRelease: item.blocking,
      reason: item.statusReason,
    })),
    note: sorted.length === 0 ? 'Every tracked requirement and risk control here has current test evidence.' : DISCLAIMER,
  };
};

export const whatDoesThisFileImplement = async (payload: ToolPayload): Promise<ToolResult> => {
  const raw = typeof payload.path === 'string' ? payload.path : '';
  const path = normalizePath(raw);
  if (path === '' || path.length > 500) return fail('Give a repository path such as src/units/glucose.ts.');
  const repo = typeof payload.repo === 'string' && payload.repo.trim() !== '' ? payload.repo.trim() : null;
  await requireReady();

  const isDirectory = raw.trim().endsWith('/');
  const tagged = isDirectory ? await getIssueKeysTaggedUnderPrefix(path) : await getIssueKeysTaggedOnPaths([path]);
  const ruleKeys = (await getAllIncludeRules())
    .filter(({ rule }) => (rule.repo === null || repo === null || rule.repo === repo) && pathMatchesPattern(rule.pattern, isDirectory ? `${path}x` : path))
    .map(({ itemKey }) => itemKey);
  const candidates = [...(await getItemsByKeys([...new Set([...tagged, ...ruleKeys])])).values()].filter(isTarget);

  // Confirm with the real scope of each item: references widen it, exclude rules narrow it.
  const settings = await loadSettings();
  const matches: TraceItemRecord[] = [];
  for (const entry of await evaluateTargets(candidates, settings)) {
    const inferred = new Map<string, Set<string>>();
    for (const file of entry.inferredScope) {
      const files = inferred.get(file.repo) ?? new Set<string>();
      files.add(file.path);
      inferred.set(file.repo, files);
    }
    const scope: TraceScope = {
      inferred,
      includes: entry.scopeRules.filter((rule) => rule.mode === 'include'),
      excludes: entry.scopeRules.filter((rule) => rule.mode === 'exclude'),
    };
    const repos = repo !== null ? [repo] : [...new Set([...inferred.keys(), ''])];
    const covered = isDirectory
      ? entry.inferredScope.some(
          (file) => (repo === null || file.repo === repo) && file.path.startsWith(path) && isInScope(scope, file.repo, file.path),
        )
      : repos.some((candidate) => isInScope(scope, candidate, path));
    if (covered) matches.push(entry.item);
  }
  const visible = await visibleOnly(matches);
  const views = await evaluateViews(visible);
  return {
    path: isDirectory ? `${path} (directory)` : path,
    repo: repo ?? 'any',
    implements: views.map((view) => ({
      ...describeItem(view),
      verifiedBy: view.testCases.map((testCase) => testCase.key),
    })),
    advice:
      views.length === 0
        ? 'No requirement or risk control is known to cover this path. Commits that reference a work item key add their files to its scope.'
        : 'Changing this path makes the verification of these work items stale. Run the listed test cases on the new commit.',
    note: DISCLAIMER,
  };
};

export const analyzeChangeImpact = async (payload: ToolPayload): Promise<ToolResult> => {
  const commit = typeof payload.commit === 'string' ? payload.commit.trim() : '';
  if (!SHA_PREFIX.test(commit)) return fail('Give a commit hash, at least its first 7 characters.');
  const repo = typeof payload.repo === 'string' && payload.repo.trim() !== '' ? payload.repo.trim() : null;
  await requireReady();
  const ids = await findChangeIdsByShaPrefix(commit, repo);
  if (ids.length === 0) return fail(`No commit starting with ${commit} has been reported to Still Verified?.`);
  if (ids.length > 1) return fail(`Several commits start with ${commit}. Give more characters of the hash or the repository.`);

  const [change] = await loadChanges(ids);
  if (!change) return fail(`The commit ${commit} could not be read.`);
  const subjects = await getChangeSummaries([change.id]);
  const affectedKeys = await findItemsAffectedByChanges([change]);
  const targets = await visibleOnly([...(await getItemsByKeys(affectedKeys)).values()].filter(isTarget));
  const views = await evaluateViews(targets);

  const affected = views
    .map((view) => {
      const cause = view.findings.find((finding) => finding.commits.some((entry) => entry.commitSha === change.commitSha));
      return {
        ...describeItem(view),
        madeStaleByThisCommit: cause !== undefined,
        testsToRunAgain: cause ? cause.testCaseKeys : [],
      };
    })
    .filter((entry) => entry.madeStaleByThisCommit || change.issueKeys.includes(entry.issueKey));

  return {
    commit: short(change.commitSha),
    repo: change.repo,
    subject: subjects.get(change.id)?.subject ?? '',
    author: change.author,
    committedAt: new Date(change.committedAt).toISOString(),
    files: change.paths.slice(0, 20),
    referencedWorkItems: change.issueKeys,
    affected,
    summary:
      affected.length === 0
        ? 'This commit does not touch code covered by any requirement or risk control you can see.'
        : `${affected.filter((entry) => entry.madeStaleByThisCommit).length} work items have stale verification because of this commit.`,
    note: DISCLAIMER,
  };
};

/** The one tool that changes something. Rovo asks the user to confirm it before it runs. */
export const requestReverificationTool = async (payload: ToolPayload, accountId: string): Promise<ToolResult> => {
  const issueKey = issueKeyFrom(payload);
  if (!issueKey) return fail('Give a work item key such as LAB-11.');
  await requireReady();
  if (!(await canEditIssue(issueKey))) return fail(`You need permission to edit ${issueKey} to request re-verification.`);
  const item = (await getItemsByKeys([issueKey])).get(issueKey);
  if (!item || !isTarget(item)) return fail(`${issueKey} is not a requirement or risk control tracked by Still Verified?.`);
  if (item.status === 'VERIFIED') return { issueKey, created: null, message: `${issueKey} is verified; no re-verification is needed.` };
  const request = await requestReverification(issueKey, accountId, await loadSettings(), Date.now());
  if (request.existing) {
    return {
      issueKey,
      created: null,
      existing: request.issueKey,
      message: `${request.issueKey} already asks to run the tests of ${issueKey} again and is still open. No new work item was created.`,
    };
  }
  return {
    issueKey,
    created: request.issueKey,
    message: `Created ${request.issueKey} to run the tests of ${issueKey} again. The status updates by itself when the results arrive.`,
  };
};
