import { changeId } from '../engine/evaluate';
import { sha256Hex } from '../engine/hash';
import type { CodeChange, RunResult, Verification } from '../engine/types';
import type { CodeChangeEvent } from '../ingest/events';
import { execute, insertRows, limitClause, query, queryIn, toNumber } from './db';
import type { SqlParam } from './db';

/**
 * The evidence ledger: code changes and verification runs. Rows are only ever
 * added; a repeated delivery of the same event changes nothing. The one
 * exception is `purgeRepository`: the demo reset uses it for the demo
 * repository, and an administrator can remove the data of one repository.
 */

export const pathHash = (path: string): string => sha256Hex(path);

interface ChangeRow {
  change_id: string;
  repo: string;
  commit_sha: string;
  committed_at: string | number;
  seq: string | number;
  author: string;
  subject: string;
}

export interface StoredChanges {
  /** Ids of every commit in the event, in event order. */
  changeIds: string[];
  /** Ids that were not in the ledger before this event. */
  newChangeIds: string[];
}

/**
 * Stores the commits of one event. `receivedAt` gives the arrival order: the
 * position inside the event breaks ties between commits of the same push.
 */
export const insertChanges = async (event: CodeChangeEvent, receivedAt: number): Promise<StoredChanges> => {
  const changeIds = event.commits.map((commit) => changeId(event.repo, commit.commitSha));
  const existingRows = await queryIn<{ change_id: string }>(
    changeIds,
    (inList) => `SELECT change_id FROM code_changes WHERE change_id IN (${inList})`,
  );
  const existing = new Set(existingRows.map((row) => row.change_id));

  const changeRows: SqlParam[][] = [];
  const pathRows: SqlParam[][] = [];
  const keyRows: SqlParam[][] = [];
  const newChangeIds: string[] = [];

  event.commits.forEach((commit, index) => {
    const id = changeIds[index] as string;
    if (existing.has(id)) return;
    newChangeIds.push(id);
    changeRows.push([
      id,
      event.repo,
      commit.commitSha,
      commit.committedAt,
      receivedAt * 1000 + index,
      commit.author,
      commit.subject,
      event.source,
      commit.paths.length,
    ]);
    for (const path of commit.paths) pathRows.push([id, pathHash(path), path]);
    for (const key of commit.issueKeys) keyRows.push([key, id]);
  });

  // Paths and keys go first: a change row without its paths could be evaluated
  // as "touches nothing" if another invocation read it in between.
  await insertRows('INSERT IGNORE INTO change_paths (change_id, path_hash, path)', pathRows, 3);
  await insertRows('INSERT IGNORE INTO change_keys (issue_key, change_id)', keyRows, 2);
  await insertRows(
    'INSERT IGNORE INTO code_changes (change_id, repo, commit_sha, committed_at, seq, author, subject, source, path_count)',
    changeRows,
    9,
  );
  return { changeIds, newChangeIds };
};

/** Full change records, with paths and work item keys, for the given ids. */
export const loadChanges = async (changeIds: readonly string[]): Promise<CodeChange[]> => {
  if (changeIds.length === 0) return [];
  const rows = await queryIn<ChangeRow>(
    changeIds,
    (inList) =>
      `SELECT change_id, repo, commit_sha, committed_at, seq, author, subject FROM code_changes WHERE change_id IN (${inList})`,
  );
  const found = rows.map((row) => row.change_id);
  const pathRows = await queryIn<{ change_id: string; path: string }>(
    found,
    (inList) => `SELECT change_id, path FROM change_paths WHERE change_id IN (${inList})`,
  );
  const keyRows = await queryIn<{ change_id: string; issue_key: string }>(
    found,
    (inList) => `SELECT change_id, issue_key FROM change_keys WHERE change_id IN (${inList})`,
  );

  const paths = new Map<string, string[]>();
  for (const row of pathRows) {
    const list = paths.get(row.change_id);
    if (list) list.push(row.path);
    else paths.set(row.change_id, [row.path]);
  }
  const keys = new Map<string, string[]>();
  for (const row of keyRows) {
    const list = keys.get(row.change_id);
    if (list) list.push(row.issue_key);
    else keys.set(row.change_id, [row.issue_key]);
  }

  return rows.map((row) => ({
    id: row.change_id,
    repo: row.repo,
    commitSha: row.commit_sha,
    committedAt: toNumber(row.committed_at),
    seq: toNumber(row.seq),
    author: row.author,
    paths: (paths.get(row.change_id) ?? []).sort(),
    issueKeys: (keys.get(row.change_id) ?? []).sort(),
  }));
};

/** Work item key to the ids of the commits that reference it. */
export const getChangeIdsTaggedWith = async (issueKeys: readonly string[]): Promise<Map<string, string[]>> => {
  const rows = await queryIn<{ issue_key: string; change_id: string }>(
    issueKeys,
    (inList) => `SELECT issue_key, change_id FROM change_keys WHERE issue_key IN (${inList})`,
  );
  const grouped = new Map<string, string[]>();
  for (const row of rows) {
    const list = grouped.get(row.issue_key);
    if (list) list.push(row.change_id);
    else grouped.set(row.issue_key, [row.change_id]);
  }
  return grouped;
};

const escapeLike = (text: string): string => text.replace(/[\\%_]/g, '\\$&');

/** The literal start of a scope pattern, up to its first wildcard. */
export const literalPrefix = (pattern: string): string => {
  const wildcard = pattern.search(/[*?]/);
  return wildcard === -1 ? pattern : pattern.slice(0, wildcard);
};

/**
 * Ids of commits made at or after `sinceCommittedAt` that touch one of the
 * exact paths or a path starting with one of the prefixes. The result may
 * contain more than the scope needs: the engine does the exact matching.
 */
export const getChangeIdsTouching = async (
  exactPaths: readonly string[],
  pathPrefixes: readonly string[],
  sinceCommittedAt: number,
): Promise<string[]> => {
  const ids = new Set<string>();
  const hashes = exactPaths.map(pathHash);
  const byHash = await queryIn<{ change_id: string }>(
    hashes,
    (inList) =>
      `SELECT DISTINCT p.change_id FROM change_paths p
         JOIN code_changes c ON c.change_id = p.change_id
        WHERE p.path_hash IN (${inList}) AND c.committed_at >= ?`,
    [],
    [sinceCommittedAt],
  );
  for (const row of byHash) ids.add(row.change_id);

  for (const prefix of new Set(pathPrefixes)) {
    const rows = await query<{ change_id: string }>(
      `SELECT DISTINCT p.change_id FROM change_paths p
         JOIN code_changes c ON c.change_id = p.change_id
        WHERE p.path LIKE ? AND c.committed_at >= ?`,
      [`${escapeLike(prefix)}%`, sinceCommittedAt],
    );
    for (const row of rows) ids.add(row.change_id);
  }
  return [...ids];
};

/** Work items referenced by any commit that touched one of these paths. */
export const getIssueKeysTaggedOnPaths = async (paths: readonly string[]): Promise<string[]> => {
  const rows = await queryIn<{ issue_key: string }>(
    paths.map(pathHash),
    (inList) =>
      `SELECT DISTINCT k.issue_key FROM change_paths p
         JOIN change_keys k ON k.change_id = p.change_id
        WHERE p.path_hash IN (${inList})`,
  );
  return [...new Set(rows.map((row) => row.issue_key))];
};

export interface VerificationInsert {
  testCaseKey: string;
  /** Empty when the test case had no linked requirement or risk control. */
  targetKey: string;
  repo: string;
  commitSha: string;
  result: RunResult;
  executedAt: number;
  seq: number;
  runId: string;
  source: string;
  targetFingerprint: string | null;
}

export const insertVerifications = async (rows: readonly VerificationInsert[]): Promise<void> => {
  await insertRows(
    `INSERT IGNORE INTO verifications
       (tc_key, target_key, repo, commit_sha, result, executed_at, seq, run_id, source, target_fingerprint)`,
    rows.map((row) => [
      row.testCaseKey,
      row.targetKey,
      row.repo,
      row.commitSha,
      row.result,
      row.executedAt,
      row.seq,
      row.runId,
      row.source,
      row.targetFingerprint,
    ]),
    10,
  );
};

interface VerificationRow {
  id: string | number;
  tc_key: string;
  target_key: string;
  repo: string;
  commit_sha: string;
  result: string;
  executed_at: string | number;
  seq: string | number;
  run_id: string;
  source: string;
  target_fingerprint: string | null;
}

/**
 * The latest run that passed or failed, for every (target, test case) pair of
 * the given targets. Skipped runs are not evidence and are left out.
 */
export const getLatestRuns = async (targetKeys: readonly string[]): Promise<Verification[]> => {
  const rows = await queryIn<VerificationRow>(
    targetKeys,
    (inList) =>
      `SELECT id, tc_key, target_key, repo, commit_sha, result, executed_at, seq, run_id, source, target_fingerprint
         FROM (
           SELECT v.*, ROW_NUMBER() OVER (
                    PARTITION BY v.target_key, v.tc_key
                    ORDER BY v.executed_at DESC, v.seq DESC, v.id DESC
                  ) AS run_rank
             FROM verifications v
            WHERE v.target_key IN (${inList}) AND v.result <> 'skipped'
         ) ranked
        WHERE run_rank = 1`,
  );
  return rows.map((row) => ({
    id: String(row.id),
    testCaseKey: row.tc_key,
    targetKey: row.target_key,
    repo: row.repo,
    commitSha: row.commit_sha,
    result: row.result as RunResult,
    executedAt: toNumber(row.executed_at),
    seq: toNumber(row.seq),
    runId: row.run_id,
    source: row.source,
    targetFingerprint: row.target_fingerprint,
  }));
};

export const countLedger = async (): Promise<{ changes: number; verifications: number }> => {
  const [changes] = await query<{ total: string | number }>('SELECT COUNT(*) AS total FROM code_changes');
  const [verifications] = await query<{ total: string | number }>('SELECT COUNT(*) AS total FROM verifications');
  return { changes: toNumber(changes?.total), verifications: toNumber(verifications?.total) };
};

export interface ChangeSummary {
  subject: string;
  source: string;
}

/** Commit message subjects, for display next to evidence. */
export const getChangeSummaries = async (changeIds: readonly string[]): Promise<Map<string, ChangeSummary>> => {
  const rows = await queryIn<{ change_id: string; subject: string; source: string }>(
    changeIds,
    (inList) => `SELECT change_id, subject, source FROM code_changes WHERE change_id IN (${inList})`,
  );
  return new Map(rows.map((row) => [row.change_id, { subject: row.subject, source: row.source }]));
};

/** Removes every commit and run of one repository. */
export const purgeRepository = async (repo: string): Promise<void> => {
  const prefix = `${escapeLike(repo)}@%`;
  await execute('DELETE FROM change_paths WHERE change_id LIKE ?', [prefix]);
  await execute('DELETE FROM change_keys WHERE change_id LIKE ?', [prefix]);
  await execute('DELETE FROM code_changes WHERE repo = ?', [repo]);
  await execute('DELETE FROM verifications WHERE repo = ?', [repo]);
};

/** Ids of the most recent commits in the ledger. */
export const getRecentChangeIds = async (limit: number): Promise<string[]> => {
  const rows = await query<{ change_id: string }>(`SELECT change_id FROM code_changes ORDER BY committed_at DESC ${limitClause(limit)}`);
  return rows.map((row) => row.change_id);
};

export interface RepositorySummary {
  repo: string;
  commits: number;
  testRuns: number;
  lastCommitAt: number | null;
}

/** Repositories that have data in the ledger, with counts. */
export const listRepositories = async (): Promise<RepositorySummary[]> => {
  const commitRows = await query<{ repo: string; total: string | number; last_at: string | number | null }>(
    'SELECT repo, COUNT(*) AS total, MAX(committed_at) AS last_at FROM code_changes GROUP BY repo',
  );
  const runRows = await query<{ repo: string; total: string | number }>(
    'SELECT repo, COUNT(*) AS total FROM verifications GROUP BY repo',
  );
  const byRepo = new Map<string, RepositorySummary>();
  for (const row of commitRows) {
    byRepo.set(row.repo, {
      repo: row.repo,
      commits: toNumber(row.total),
      testRuns: 0,
      lastCommitAt: row.last_at == null ? null : toNumber(row.last_at),
    });
  }
  for (const row of runRows) {
    const entry = byRepo.get(row.repo) ?? { repo: row.repo, commits: 0, testRuns: 0, lastCommitAt: null };
    entry.testRuns = toNumber(row.total);
    byRepo.set(row.repo, entry);
  }
  return [...byRepo.values()].sort((a, b) => a.repo.localeCompare(b.repo));
};

/** Work items whose evaluation uses data of this repository: referenced by its commits or verified by its runs. */
export const getIssueKeysUsingRepository = async (repo: string): Promise<string[]> => {
  const tagged = await query<{ issue_key: string }>(
    `SELECT DISTINCT k.issue_key FROM change_keys k
       JOIN code_changes c ON c.change_id = k.change_id
      WHERE c.repo = ?`,
    [repo],
  );
  const verified = await query<{ target_key: string }>(
    "SELECT DISTINCT target_key FROM verifications WHERE repo = ? AND target_key <> ''",
    [repo],
  );
  return [...new Set([...tagged.map((row) => row.issue_key), ...verified.map((row) => row.target_key)])];
};

export interface RunSummary {
  repo: string;
  runId: string;
  commitSha: string;
  source: string;
  executedAt: number;
}

/** Recorded verification runs, newest first. One entry per CI run, not per test case. */
export const getRecentRuns = async (limit: number): Promise<RunSummary[]> => {
  const rows = await query<{ repo: string; run_id: string; commit_sha: string; source: string; executed_at: string | number }>(
    `SELECT repo, run_id, commit_sha, source, MAX(executed_at) AS executed_at
       FROM verifications GROUP BY repo, run_id, commit_sha, source
      ORDER BY executed_at DESC ${limitClause(limit)}`,
  );
  return rows.map((row) => ({
    repo: row.repo,
    runId: row.run_id,
    commitSha: row.commit_sha,
    source: row.source,
    executedAt: toNumber(row.executed_at),
  }));
};

export interface RunRow {
  testCaseKey: string;
  targetKey: string;
  result: RunResult;
}

/** What one CI run recorded: one row per test case and verified work item. */
export const getRunRows = async (repo: string, runId: string): Promise<RunRow[]> => {
  const rows = await query<{ tc_key: string; target_key: string; result: string }>(
    'SELECT tc_key, target_key, result FROM verifications WHERE repo = ? AND run_id = ?',
    [repo, runId],
  );
  return rows.map((row) => ({ testCaseKey: row.tc_key, targetKey: row.target_key, result: row.result as RunResult }));
};

/** Work items referenced by commits that touched a path under this directory prefix. */
export const getIssueKeysTaggedUnderPrefix = async (prefix: string): Promise<string[]> => {
  const rows = await query<{ issue_key: string }>(
    `SELECT DISTINCT k.issue_key FROM change_paths p
       JOIN change_keys k ON k.change_id = p.change_id
      WHERE p.path LIKE ? ${limitClause(500)}`,
    [`${escapeLike(prefix)}%`],
  );
  return rows.map((row) => row.issue_key);
};

/** Commits whose hash starts with the given prefix (at least 7 characters). */
export const findChangeIdsByShaPrefix = async (shaPrefix: string, repo: string | null): Promise<string[]> => {
  const rows = await query<{ change_id: string }>(
    repo === null
      ? `SELECT change_id FROM code_changes WHERE commit_sha LIKE ? ${limitClause(5)}`
      : `SELECT change_id FROM code_changes WHERE commit_sha LIKE ? AND repo = ? ${limitClause(5)}`,
    repo === null ? [`${escapeLike(shaPrefix.toLowerCase())}%`] : [`${escapeLike(shaPrefix.toLowerCase())}%`, repo],
  );
  return rows.map((row) => row.change_id);
};
