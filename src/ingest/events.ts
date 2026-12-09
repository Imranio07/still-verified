import { normalizePath } from '../engine/scope';
import type { RunResult } from '../engine/types';
import { parseJUnit, resultsByIssueKey } from './junit';
import { extractIssueKeys, isIssueKey } from './keys';

/**
 * Validation of ingestion requests. Pure: no storage, no Forge APIs. The web
 * trigger and the demo simulator both produce an `IngestEvent` through here, so
 * demo events and CI events follow exactly the same path.
 */

export interface WebTriggerRequest {
  method?: string;
  headers?: Record<string, string[] | undefined>;
  body?: string;
  queryParameters?: Record<string, string[] | undefined>;
}

export interface CommitInput {
  commitSha: string;
  committedAt: number;
  author: string;
  /** First line of the commit message, for display. */
  subject: string;
  paths: string[];
  issueKeys: string[];
}

export interface CodeChangeEvent {
  type: 'code-change';
  repo: string;
  source: string;
  commits: CommitInput[];
}

export interface TestCaseResult {
  testCaseKey: string;
  result: RunResult;
}

export interface TestResultEvent {
  type: 'test-result';
  repo: string;
  source: string;
  commitSha: string;
  runId: string;
  executedAt: number;
  results: TestCaseResult[];
}

export type IngestEvent = CodeChangeEvent | TestResultEvent;

export type RejectReason = 'method-not-allowed' | 'too-large' | 'unsupported-media-type' | 'invalid';

export type ParseResult = { ok: true; event: IngestEvent } | { ok: false; reason: RejectReason; message: string };

export const LIMITS = {
  bodyChars: 1_000_000,
  commitsPerEvent: 100,
  pathsPerCommit: 2000,
  pathChars: 500,
  resultsPerEvent: 2000,
  issueKeysPerCommit: 50,
  /** Commit and run times may be at most this far ahead of the server clock. */
  futureSkewMs: 24 * 60 * 60 * 1000,
} as const;

const EARLIEST_TIME = Date.UTC(2000, 0, 1);
const REPO_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const SHA_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/#@+-]{0,199}$/;
const SOURCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,49}$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;
// Separate non-global copy: `test` on a global expression keeps state between calls.
const HAS_CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const RESULTS: readonly RunResult[] = ['passed', 'failed', 'skipped'];

class ValidationError extends Error {}

const fail = (message: string): never => {
  throw new ValidationError(message);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const requireString = (value: unknown, field: string): string => {
  if (typeof value !== 'string' || value.trim() === '') return fail(`"${field}" is required and must be a non-empty string.`);
  return value.trim();
};

const requirePattern = (value: unknown, field: string, pattern: RegExp, hint: string): string => {
  const text = requireString(value, field);
  if (!pattern.test(text)) return fail(`"${field}" is not valid: ${hint}.`);
  return text;
};

const parseRepo = (value: unknown): string =>
  requirePattern(value, 'repo', REPO_PATTERN, 'use letters, digits, ".", "_", "-" and "/", up to 200 characters');

const parseSha = (value: unknown, field: string): string => {
  const text = requireString(value, field).toLowerCase();
  if (!SHA_PATTERN.test(text)) return fail(`"${field}" must be a full commit hash (40 or 64 hexadecimal characters).`);
  return text;
};

const parseSource = (value: unknown): string => {
  if (value === undefined || value === null || value === '') return 'ci';
  return requirePattern(value, 'source', SOURCE_PATTERN, 'use letters, digits, ".", "_" and "-", up to 50 characters');
};

const parseTime = (value: unknown, field: string, now: number): number => {
  const text = requireString(value, field);
  // An offset or "Z" is required: a time without one would be read in the server's zone.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/.test(text)) {
    return fail(`"${field}" must be an ISO 8601 time with a time zone, for example 2026-12-08T10:15:00Z.`);
  }
  const time = Date.parse(text);
  if (Number.isNaN(time)) return fail(`"${field}" is not a valid time.`);
  if (time < EARLIEST_TIME) return fail(`"${field}" is too far in the past.`);
  if (time > now + LIMITS.futureSkewMs) return fail(`"${field}" is in the future.`);
  return time;
};

const cleanText = (value: unknown, maxChars: number, fallback: string): string => {
  if (typeof value !== 'string') return fallback;
  const text = value.replace(CONTROL_CHARS, ' ').trim().slice(0, maxChars);
  return text === '' ? fallback : text;
};

const parsePaths = (value: unknown, field: string): string[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return fail(`"${field}" must be an array of file paths.`);
  if (value.length > LIMITS.pathsPerCommit) return fail(`"${field}" has more than ${LIMITS.pathsPerCommit} paths.`);
  const paths = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string') return fail(`"${field}" must contain only strings.`);
    if (HAS_CONTROL_CHARS.test(entry)) return fail(`"${field}" contains a path with control characters.`);
    const path = normalizePath(entry);
    if (path === '') continue;
    if (path.length > LIMITS.pathChars) return fail(`"${field}" contains a path longer than ${LIMITS.pathChars} characters.`);
    paths.add(path);
  }
  return [...paths];
};

const parseIssueKeys = (value: unknown, field: string): string[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return fail(`"${field}" must be an array of work item keys.`);
  const keys: string[] = [];
  for (const entry of value) {
    if (!isIssueKey(entry)) return fail(`"${field}" contains a value that is not a work item key such as LAB-21.`);
    if (!keys.includes(entry)) keys.push(entry);
  }
  return keys;
};

const parseCommit = (value: unknown, index: number, now: number): CommitInput => {
  const field = `commits[${index}]`;
  if (!isRecord(value)) return fail(`"${field}" must be an object.`);
  const message = typeof value.message === 'string' ? value.message : '';
  const issueKeys = parseIssueKeys(value.issueKeys, `${field}.issueKeys`);
  for (const key of extractIssueKeys(message)) if (!issueKeys.includes(key)) issueKeys.push(key);
  if (issueKeys.length > LIMITS.issueKeysPerCommit) {
    return fail(`"${field}" references more than ${LIMITS.issueKeysPerCommit} work items.`);
  }
  return {
    commitSha: parseSha(value.sha, `${field}.sha`),
    committedAt: parseTime(value.committedAt, `${field}.committedAt`, now),
    author: cleanText(value.author, 200, 'unknown'),
    subject: cleanText(message.split('\n')[0], 200, ''),
    paths: parsePaths(value.paths, `${field}.paths`),
    issueKeys,
  };
};

const parseCodeChange = (body: Record<string, unknown>, now: number): CodeChangeEvent => {
  if (!Array.isArray(body.commits) || body.commits.length === 0) return fail('"commits" must be a non-empty array.');
  if (body.commits.length > LIMITS.commitsPerEvent) {
    return fail(`"commits" has more than ${LIMITS.commitsPerEvent} entries. Send them in several requests.`);
  }
  const commits = body.commits.map((commit, index) => parseCommit(commit, index, now));
  const seen = new Set<string>();
  for (const commit of commits) {
    if (seen.has(commit.commitSha)) return fail(`"commits" lists ${commit.commitSha} more than once.`);
    seen.add(commit.commitSha);
  }
  return { type: 'code-change', repo: parseRepo(body.repo), source: parseSource(body.source), commits };
};

const parseResults = (value: unknown): TestCaseResult[] => {
  if (!Array.isArray(value)) return fail('"results" must be an array.');
  const byKey = new Map<string, RunResult>();
  for (const [index, entry] of value.entries()) {
    const field = `results[${index}]`;
    if (!isRecord(entry)) return fail(`"${field}" must be an object.`);
    const { testCaseKey, result } = entry;
    if (!isIssueKey(testCaseKey)) return fail(`"${field}.testCaseKey" must be a work item key such as LAB-21.`);
    if (!RESULTS.includes(result as RunResult)) return fail(`"${field}.result" must be "passed", "failed" or "skipped".`);
    if (byKey.has(testCaseKey)) return fail(`"results" lists ${testCaseKey} more than once.`);
    byKey.set(testCaseKey, result as RunResult);
  }
  return [...byKey.entries()].map(([testCaseKey, result]) => ({ testCaseKey, result }));
};

interface TestResultFields {
  repo: unknown;
  commitSha: unknown;
  runId: unknown;
  executedAt: unknown;
  source: unknown;
}

const buildTestResult = (fields: TestResultFields, results: TestCaseResult[], now: number): TestResultEvent => {
  if (results.length === 0) return fail('The request contains no test result with a work item key.');
  if (results.length > LIMITS.resultsPerEvent) {
    return fail(`The request has results for more than ${LIMITS.resultsPerEvent} test cases. Send them in several requests.`);
  }
  const executedAt =
    fields.executedAt === undefined || fields.executedAt === null || fields.executedAt === ''
      ? now
      : parseTime(fields.executedAt, 'executedAt', now);
  return {
    type: 'test-result',
    repo: parseRepo(fields.repo),
    source: parseSource(fields.source),
    commitSha: parseSha(fields.commitSha, 'commitSha'),
    runId: requirePattern(
      fields.runId,
      'runId',
      RUN_ID_PATTERN,
      'use letters, digits and ". _ : / # @ + -", up to 200 characters',
    ),
    executedAt,
    results,
  };
};

const resultsFromJUnit = (xml: unknown): TestCaseResult[] => {
  if (typeof xml !== 'string' || xml.trim() === '') return fail('The JUnit XML is empty.');
  const parsed = parseJUnit(xml);
  if (!parsed.ok) return fail(parsed.message);
  return resultsByIssueKey(parsed.testCases);
};

const parseJsonBody = (text: string, now: number): IngestEvent => {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return fail('The body is not valid JSON.');
  }
  if (!isRecord(body)) return fail('The body must be a JSON object.');

  if (body.type === 'code-change') return parseCodeChange(body, now);
  if (body.type === 'test-result') {
    const hasResults = body.results !== undefined;
    const hasJUnit = body.junitXml !== undefined;
    if (hasResults === hasJUnit) return fail('Send either "results" or "junitXml", not both and not neither.');
    const results = hasResults ? parseResults(body.results) : resultsFromJUnit(body.junitXml);
    return buildTestResult(
      { repo: body.repo, commitSha: body.commitSha, runId: body.runId, executedAt: body.executedAt, source: body.source },
      results,
      now,
    );
  }
  return fail('"type" must be "code-change" or "test-result".');
};

const first = (values: string[] | undefined): string | undefined => values?.[0];

const header = (request: WebTriggerRequest, name: string): string | undefined => {
  const wanted = name.toLowerCase();
  for (const [key, values] of Object.entries(request.headers ?? {})) {
    if (key.toLowerCase() === wanted) return first(values);
  }
  return undefined;
};

/** The token from `Authorization: Bearer <token>` or `X-SV-Token: <token>`. Never read from the URL. */
export const readToken = (request: WebTriggerRequest): string | null => {
  const authorization = header(request, 'authorization');
  const bearer = authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (bearer) return bearer;
  const custom = header(request, 'x-sv-token')?.trim();
  return custom ? custom : null;
};

export const parseIngestRequest = (request: WebTriggerRequest, now: number): ParseResult => {
  if ((request.method ?? '').toUpperCase() !== 'POST') {
    return { ok: false, reason: 'method-not-allowed', message: 'Use POST.' };
  }
  const body = request.body ?? '';
  if (body.length > LIMITS.bodyChars) {
    return { ok: false, reason: 'too-large', message: `The body is larger than ${LIMITS.bodyChars} characters.` };
  }
  if (body.trim() === '') return { ok: false, reason: 'invalid', message: 'The body is empty.' };

  const contentType = (header(request, 'content-type') ?? '').toLowerCase();
  const isJson = contentType.includes('json');
  const isXml = contentType.includes('xml');
  if (!isJson && !isXml) {
    return {
      ok: false,
      reason: 'unsupported-media-type',
      message: 'Set Content-Type to application/json or application/xml.',
    };
  }

  try {
    if (isJson) return { ok: true, event: parseJsonBody(body, now) };
    const query = request.queryParameters ?? {};
    const event = buildTestResult(
      {
        repo: first(query.repo),
        commitSha: first(query.commit),
        runId: first(query.runId),
        executedAt: first(query.executedAt),
        source: first(query.source),
      },
      resultsFromJUnit(body),
      now,
    );
    return { ok: true, event };
  } catch (error) {
    if (error instanceof ValidationError) return { ok: false, reason: 'invalid', message: error.message };
    throw error;
  }
};

/**
 * The repository a request names, if it names a valid one, even when the rest
 * of the request is invalid. Used only to label rejected requests in the
 * ingestion status.
 */
export const repoHint = (request: WebTriggerRequest): string | null => {
  const fromQuery = first(request.queryParameters?.repo);
  let candidate: unknown = fromQuery;
  if (candidate === undefined && typeof request.body === 'string' && request.body.length <= LIMITS.bodyChars) {
    try {
      const body: unknown = JSON.parse(request.body);
      if (isRecord(body)) candidate = body.repo;
    } catch {
      candidate = undefined;
    }
  }
  return typeof candidate === 'string' && REPO_PATTERN.test(candidate.trim()) ? candidate.trim() : null;
};
