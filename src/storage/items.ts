import type { ItemKind } from '../domain/settings';
import type { SafetyClass, ScopeRule, VerificationStatus } from '../engine/types';
import { execute, insertRows, limitClause, query, queryIn, toNullableNumber, toNumber } from './db';

/**
 * Projection of Jira work items that take part in verification: requirements,
 * risk controls, test cases and change requests, plus the "verifies" links
 * between test cases and the items they verify.
 */

export interface TraceItemRecord {
  issueKey: string;
  issueId: string;
  projectKey: string;
  kind: ItemKind;
  summary: string;
  safetyClassOverride: SafetyClass | null;
  fingerprint: string | null;
  fingerprintChangedAt: number | null;
  status: VerificationStatus | null;
  statusReason: string | null;
  blocking: boolean;
  evaluatedAt: number | null;
  updatedAt: number;
  /** Last value written to the work item property, or null when none was written. */
  propertyState: string | null;
}

interface TraceItemRow {
  issue_key: string;
  issue_id: string;
  project_key: string;
  kind: string;
  summary: string;
  safety_class_override: string | null;
  fingerprint: string | null;
  fingerprint_changed_at: string | number | null;
  status: string | null;
  status_reason: string | null;
  blocking: number;
  evaluated_at: string | number | null;
  updated_at: string | number;
  property_state: string | null;
}

const ITEM_COLUMNS =
  'issue_key, issue_id, project_key, kind, summary, safety_class_override, fingerprint, fingerprint_changed_at, ' +
  'status, status_reason, blocking, evaluated_at, updated_at, property_state';

const toRecord = (row: TraceItemRow): TraceItemRecord => ({
  issueKey: row.issue_key,
  issueId: row.issue_id,
  projectKey: row.project_key,
  kind: row.kind as ItemKind,
  summary: row.summary,
  safetyClassOverride: (row.safety_class_override as SafetyClass | null) ?? null,
  fingerprint: row.fingerprint,
  fingerprintChangedAt: toNullableNumber(row.fingerprint_changed_at),
  status: (row.status as VerificationStatus | null) ?? null,
  statusReason: row.status_reason,
  blocking: row.blocking === 1,
  evaluatedAt: toNullableNumber(row.evaluated_at),
  updatedAt: toNumber(row.updated_at),
  propertyState: row.property_state ?? null,
});

export const getItemsByKeys = async (keys: readonly string[]): Promise<Map<string, TraceItemRecord>> => {
  const rows = await queryIn<TraceItemRow>(
    keys,
    (inList) => `SELECT ${ITEM_COLUMNS} FROM trace_items WHERE issue_key IN (${inList})`,
  );
  return new Map(rows.map((row) => [row.issue_key, toRecord(row)]));
};

export const getItemsByIssueId = async (issueId: string): Promise<TraceItemRecord[]> => {
  const rows = await query<TraceItemRow>(`SELECT ${ITEM_COLUMNS} FROM trace_items WHERE issue_id = ?`, [issueId]);
  return rows.map(toRecord);
};

export interface ItemUpsert {
  issueKey: string;
  issueId: string;
  projectKey: string;
  kind: ItemKind;
  summary: string;
  fingerprint: string | null;
}

/**
 * Inserts or updates one item in a single statement, so two Jira events for
 * the same work item cannot collide. `fingerprint_changed_at` moves only when
 * the fingerprint really changes.
 */
export const upsertItem = async (item: ItemUpsert, now: number): Promise<void> => {
  await execute(
    `INSERT INTO trace_items
       (issue_key, issue_id, project_key, kind, summary, fingerprint, fingerprint_changed_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       issue_id = VALUES(issue_id),
       project_key = VALUES(project_key),
       kind = VALUES(kind),
       summary = VALUES(summary),
       fingerprint_changed_at = IF(fingerprint <=> VALUES(fingerprint), fingerprint_changed_at, VALUES(fingerprint_changed_at)),
       fingerprint = VALUES(fingerprint),
       updated_at = VALUES(updated_at)`,
    [item.issueKey, item.issueId, item.projectKey, item.kind, item.summary.slice(0, 255), item.fingerprint, now, now],
  );
};

/** Removes the item, its links and its manual scope rules. Ledger rows and findings stay as history. */
export const deleteItem = async (issueKey: string): Promise<void> => {
  await execute('DELETE FROM trace_links WHERE tc_key = ?', [issueKey]);
  await execute('DELETE FROM trace_links WHERE target_key = ?', [issueKey]);
  await execute('DELETE FROM scope_rules WHERE item_key = ?', [issueKey]);
  await execute('DELETE FROM trace_items WHERE issue_key = ?', [issueKey]);
};

export const updateEvaluation = async (
  issueKey: string,
  status: VerificationStatus,
  reason: string,
  blocking: boolean,
  now: number,
): Promise<void> => {
  await execute(
    'UPDATE trace_items SET status = ?, status_reason = ?, blocking = ?, evaluated_at = ? WHERE issue_key = ?',
    [status, reason, blocking ? 1 : 0, now, issueKey],
  );
};

interface LinkRow {
  tc_key: string;
  target_key: string;
}

const groupLinks = (rows: readonly LinkRow[], by: keyof LinkRow, value: keyof LinkRow): Map<string, string[]> => {
  const grouped = new Map<string, string[]>();
  for (const row of rows) {
    const list = grouped.get(row[by]);
    if (list) list.push(row[value]);
    else grouped.set(row[by], [row[value]]);
  }
  return grouped;
};

/** Target key to the test cases that verify it. */
export const getTestCasesForTargets = async (targetKeys: readonly string[]): Promise<Map<string, string[]>> => {
  const rows = await queryIn<LinkRow>(
    targetKeys,
    (inList) => `SELECT tc_key, target_key FROM trace_links WHERE target_key IN (${inList})`,
  );
  return groupLinks(rows, 'target_key', 'tc_key');
};

/** Test case key to the items it verifies. */
export const getTargetsForTestCases = async (testCaseKeys: readonly string[]): Promise<Map<string, string[]>> => {
  const rows = await queryIn<LinkRow>(
    testCaseKeys,
    (inList) => `SELECT tc_key, target_key FROM trace_links WHERE tc_key IN (${inList})`,
  );
  return groupLinks(rows, 'tc_key', 'target_key');
};

const replaceLinks = async (
  fixedColumn: 'tc_key' | 'target_key',
  fixedKey: string,
  otherKeys: readonly string[],
  now: number,
): Promise<{ added: string[]; removed: string[] }> => {
  const otherColumn = fixedColumn === 'tc_key' ? 'target_key' : 'tc_key';
  const existingRows = await query<LinkRow>(`SELECT tc_key, target_key FROM trace_links WHERE ${fixedColumn} = ?`, [fixedKey]);
  const existing = new Set(existingRows.map((row) => row[otherColumn]));
  const wanted = new Set(otherKeys);

  const removed = [...existing].filter((key) => !wanted.has(key));
  const added = [...wanted].filter((key) => !existing.has(key));

  for (const key of removed) {
    await execute(`DELETE FROM trace_links WHERE ${fixedColumn} = ? AND ${otherColumn} = ?`, [fixedKey, key]);
  }
  await insertRows(
    'INSERT IGNORE INTO trace_links (tc_key, target_key, created_at)',
    added.map((key) => (fixedColumn === 'tc_key' ? [fixedKey, key, now] : [key, fixedKey, now])),
    3,
  );
  return { added, removed };
};

export const replaceLinksForTestCase = (testCaseKey: string, targetKeys: readonly string[], now: number) =>
  replaceLinks('tc_key', testCaseKey, targetKeys, now);

export const replaceLinksForTarget = (targetKey: string, testCaseKeys: readonly string[], now: number) =>
  replaceLinks('target_key', targetKey, testCaseKeys, now);

interface ScopeRuleRow {
  item_key: string;
  mode: string;
  repo: string | null;
  pattern: string;
}

const toScopeRule = (row: ScopeRuleRow): ScopeRule => ({
  pattern: row.pattern,
  mode: row.mode === 'exclude' ? 'exclude' : 'include',
  repo: row.repo,
});

export const getScopeRules = async (itemKeys: readonly string[]): Promise<Map<string, ScopeRule[]>> => {
  const rows = await queryIn<ScopeRuleRow>(
    itemKeys,
    (inList) => `SELECT item_key, mode, repo, pattern FROM scope_rules WHERE item_key IN (${inList}) ORDER BY id`,
  );
  const grouped = new Map<string, ScopeRule[]>();
  for (const row of rows) {
    const list = grouped.get(row.item_key);
    if (list) list.push(toScopeRule(row));
    else grouped.set(row.item_key, [toScopeRule(row)]);
  }
  return grouped;
};

/** Every manual include rule. Used to find the items a new commit may touch. */
export const getAllIncludeRules = async (): Promise<Array<{ itemKey: string; rule: ScopeRule }>> => {
  const rows = await query<ScopeRuleRow>("SELECT item_key, mode, repo, pattern FROM scope_rules WHERE mode = 'include'");
  return rows.map((row) => ({ itemKey: row.item_key, rule: toScopeRule(row) }));
};

export const countItemsByKind = async (): Promise<Record<ItemKind, number>> => {
  const rows = await query<{ kind: string; total: string | number }>(
    'SELECT kind, COUNT(*) AS total FROM trace_items GROUP BY kind',
  );
  const counts: Record<ItemKind, number> = { REQ: 0, RC: 0, TC: 0, CR: 0 };
  for (const row of rows) if (row.kind in counts) counts[row.kind as ItemKind] = toNumber(row.total);
  return counts;
};

/** Requirements and risk controls of one project, at most `limit` of them. */
export const getTargetsByProject = async (projectKey: string, limit: number): Promise<TraceItemRecord[]> => {
  const rows = await query<TraceItemRow>(
    `SELECT ${ITEM_COLUMNS} FROM trace_items WHERE project_key = ? AND kind IN ('REQ', 'RC') ORDER BY issue_key ${limitClause(limit)}`,
    [projectKey],
  );
  return rows.map(toRecord);
};

export const countTargetsByProject = async (projectKey: string): Promise<number> => {
  const [row] = await query<{ total: string | number }>(
    "SELECT COUNT(*) AS total FROM trace_items WHERE project_key = ? AND kind IN ('REQ', 'RC')",
    [projectKey],
  );
  return toNumber(row?.total);
};

/** Replaces the manual scope rules of one work item. */
export const replaceScopeRules = async (
  itemKey: string,
  rules: readonly ScopeRule[],
  accountId: string,
  now: number,
): Promise<void> => {
  await execute('DELETE FROM scope_rules WHERE item_key = ?', [itemKey]);
  await insertRows(
    'INSERT INTO scope_rules (item_key, mode, repo, pattern, created_by, created_at)',
    rules.map((rule) => [itemKey, rule.mode, rule.repo, rule.pattern, accountId, now]),
    6,
  );
};

export const setSafetyClassOverride = async (issueKey: string, safetyClass: SafetyClass | null): Promise<void> => {
  await execute('UPDATE trace_items SET safety_class_override = ? WHERE issue_key = ?', [safetyClass, issueKey]);
};

/** Keys of tracked work items, optionally only requirements and risk controls. */
export const getTrackedKeys = async (targetsOnly: boolean, limit: number): Promise<string[]> => {
  const where = targetsOnly ? "WHERE kind IN ('REQ', 'RC')" : '';
  const rows = await query<{ issue_key: string }>(`SELECT issue_key FROM trace_items ${where} ORDER BY issue_key ${limitClause(limit)}`);
  return rows.map((row) => row.issue_key);
};

/** Projects that have at least one tracked work item. */
export const getTrackedProjectKeys = async (): Promise<string[]> => {
  const rows = await query<{ project_key: string }>('SELECT DISTINCT project_key FROM trace_items ORDER BY project_key');
  return rows.map((row) => row.project_key);
};

export const setPropertyState = async (issueKey: string, state: string | null): Promise<void> => {
  await execute('UPDATE trace_items SET property_state = ? WHERE issue_key = ?', [state, issueKey]);
};

/** Requirements and risk controls of a project that block a release, and how many there are. */
export const getBlockingTargets = async (projectKey: string, limit: number): Promise<{ keys: string[]; total: number }> => {
  const rows = await query<{ issue_key: string }>(
    `SELECT issue_key FROM trace_items
      WHERE project_key = ? AND kind IN ('REQ', 'RC') AND blocking = 1
      ORDER BY issue_key ${limitClause(limit)}`,
    [projectKey],
  );
  const [count] = await query<{ total: string | number }>(
    "SELECT COUNT(*) AS total FROM trace_items WHERE project_key = ? AND kind IN ('REQ', 'RC') AND blocking = 1",
    [projectKey],
  );
  return { keys: rows.map((row) => row.issue_key), total: toNumber(count?.total) };
};

/** Requirements and risk controls that are not verified, across the given projects. */
export const getUnverifiedTargets = async (projectKeys: readonly string[], limit: number): Promise<TraceItemRecord[]> => {
  const rows = await queryIn<TraceItemRow>(
    projectKeys,
    (inList) =>
      `SELECT ${ITEM_COLUMNS} FROM trace_items
        WHERE project_key IN (${inList}) AND kind IN ('REQ', 'RC') AND status IS NOT NULL AND status <> 'VERIFIED'
        ORDER BY blocking DESC, issue_key ${limitClause(limit)}`,
  );
  return rows.map(toRecord);
};
