import { sha256Hex } from '../engine/hash';
import type { RunResult } from '../engine/types';

/**
 * Teamwork Graph objects built from the evidence ledger. Pure functions: the
 * connector service sends what these return.
 *
 *   repository - the container every commit and build needs
 *   commit     - a code change, associated with the work items in its message
 *   build      - one verification run: test counts and the commit it ran on,
 *                associated with the test cases and the work items they verify
 *
 * Test-run objects are not sent: they can be neither read back through the
 * Teamwork Graph API nor found in Rovo Search (stage 0, spike S3).
 */

export const SCHEMA_VERSION = '2.0';
/** Commit and build lists in the graph stay readable with this many work item associations. */
const ASSOCIATION_LIMIT = 50;
const FILE_LIMIT = 100;

/** Everyone who can use this Atlassian workspace, the same people who can use its Jira. */
const PERMISSIONS = [{ accessControls: [{ principals: [{ type: 'ATLASSIAN_WORKSPACE' as const }] }] }];

export const repositoryObjectId = (repo: string): string => `repo-${sha256Hex(repo).slice(0, 32)}`;
export const commitObjectId = (repo: string, commitSha: string): string =>
  `commit-${sha256Hex(`${repo}@${commitSha.toLowerCase()}`).slice(0, 40)}`;
export const buildObjectId = (repo: string, runId: string): string => `run-${sha256Hex(`${repo}#${runId}`).slice(0, 40)}`;

/** A stable positive number for a run id, which builds require. */
export const buildNumberFor = (runId: string): number => {
  const digits = runId.match(/(\d+)(?!.*\d)/)?.[1];
  if (digits && digits.length <= 9) return Number(digits);
  return parseInt(sha256Hex(runId).slice(0, 7), 16);
};

const iso = (time: number): string => new Date(time).toISOString();

/** Where an object links to. Our ledger has no URLs of the source system, so objects link to Jira. */
export interface LinkTarget {
  /** Jira site URL, for example https://example.atlassian.net */
  baseUrl: string;
}

/**
 * A Jira search for the work items an object concerns. One object can concern
 * many work items (a run verifies several), so it never links to just one of
 * them: a single /browse/ link would make the object look like that work item.
 */
export const searchUrl = (link: LinkTarget, issueKeys: readonly string[]): string => {
  const keys = [...new Set(issueKeys)].slice(0, ASSOCIATION_LIMIT);
  if (keys.length === 0) return `${link.baseUrl}/jira`;
  return `${link.baseUrl}/issues/?jql=${encodeURIComponent(`key in (${keys.join(', ')}) ORDER BY key`)}`;
};

const associations = (keys: readonly string[], now: number) =>
  keys.length === 0
    ? undefined
    : { lastUpdatedAt: iso(now), set: [{ associationType: 'issueIdOrKeys', values: [...new Set(keys)].slice(0, ASSOCIATION_LIMIT) }] };

const containerKey = (repo: string) => ({
  type: 'atlassian:repository' as const,
  value: { repositoryId: repositoryObjectId(repo) },
});

export interface RepositoryInput {
  repo: string;
  firstSeenAt: number;
}

export const repositoryObject = (input: RepositoryInput, link: LinkTarget, now: number) => ({
  schemaVersion: SCHEMA_VERSION,
  id: repositoryObjectId(input.repo),
  updateSequenceNumber: now,
  displayName: input.repo,
  description: `Repository ${input.repo}, as reported to Still Verified? by CI.`,
  url: `${link.baseUrl}/jira`,
  createdAt: iso(input.firstSeenAt),
  lastUpdatedAt: iso(now),
  permissions: PERMISSIONS,
  'atlassian:repository': { name: input.repo },
});

export interface CommitInput {
  repo: string;
  commitSha: string;
  subject: string;
  author: string;
  committedAt: number;
  paths: readonly string[];
  issueKeys: readonly string[];
}

export const commitObject = (input: CommitInput, link: LinkTarget, now: number) => {
  const subject = input.subject === '' ? `Commit ${input.commitSha.slice(0, 7)}` : input.subject;
  const files = input.paths.slice(0, FILE_LIMIT);
  return {
    schemaVersion: SCHEMA_VERSION,
    id: commitObjectId(input.repo, input.commitSha),
    updateSequenceNumber: now,
    displayName: subject,
    description: `${subject} (${input.author}, ${input.repo})`,
    url: searchUrl(link, input.issueKeys),
    createdAt: iso(input.committedAt),
    lastUpdatedAt: iso(now),
    permissions: PERMISSIONS,
    containerKey: containerKey(input.repo),
    associations: associations(input.issueKeys, now),
    'atlassian:commit': {
      hash: input.commitSha,
      displayId: input.commitSha.slice(0, 7),
      message: subject,
      flags: [],
      fileCount: input.paths.length,
      files: files.map((path) => ({
        path,
        url: searchUrl(link, input.issueKeys),
        changeType: 'MODIFIED',
        linesAdded: 0,
        linesRemoved: 0,
      })),
      authorTimestamp: iso(input.committedAt),
    },
  };
};

export interface RunInput {
  repo: string;
  runId: string;
  commitSha: string;
  source: string;
  executedAt: number;
  /** One result per test case of the run. */
  results: ReadonlyArray<{ testCaseKey: string; result: RunResult }>;
  /** Requirements and risk controls the run verified. */
  targetKeys: readonly string[];
}

export const buildObject = (input: RunInput, link: LinkTarget, now: number) => {
  const passed = input.results.filter((entry) => entry.result === 'passed').length;
  const failed = input.results.filter((entry) => entry.result === 'failed').length;
  const skipped = input.results.filter((entry) => entry.result === 'skipped').length;
  const testCaseKeys = input.results.map((entry) => entry.testCaseKey);
  return {
    schemaVersion: SCHEMA_VERSION,
    id: buildObjectId(input.repo, input.runId),
    updateSequenceNumber: now,
    displayName: `Verification run ${input.runId}`,
    description: `${passed} of ${input.results.length} test cases passed on commit ${input.commitSha.slice(0, 7)} (${input.source}).`,
    url: searchUrl(link, [...input.targetKeys, ...testCaseKeys]),
    createdAt: iso(input.executedAt),
    lastUpdatedAt: iso(now),
    permissions: PERMISSIONS,
    containerKey: containerKey(input.repo),
    associations: associations([...input.targetKeys, ...testCaseKeys], now),
    'atlassian:build': {
      pipelineId: input.source,
      buildNumber: buildNumberFor(input.runId),
      label: `Verification run ${input.runId}`,
      state: failed > 0 ? ('FAILED' as const) : ('SUCCESSFUL' as const),
      testInfo: { totalNumber: input.results.length, numberPassed: passed, numberFailed: failed, numberSkipped: skipped },
      references: [{ commit: { id: input.commitSha, repositoryUri: `${link.baseUrl}/jira` } }],
    },
  };
};
