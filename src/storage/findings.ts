import type { Finding, RuleId, SafetyClass, Waiver } from '../engine/types';
import { chunk, execute, limitClause, placeholders, query, queryIn, toNumber } from './db';

/**
 * Findings are the audit trail of the engine: a row is opened when a rule
 * starts to fire for a cause and resolved when it stops. Rows are never
 * deleted. Waivers are kept the same way: revoked, not removed.
 */

interface FindingRow {
  id: string | number;
  rule_id: string;
  subject_key: string;
  cause_key: string;
  severity: string;
  waiver_id: string | number | null;
  blocking: number;
}

const identity = (ruleId: string, causeKey: string): string => `${ruleId}|${causeKey}`;

/** Evidence is stored as JSON text. Very long lists are cut so one finding stays small. */
const EVIDENCE_ITEM_LIMIT = 50;

const serializeEvidence = (finding: Finding): string =>
  JSON.stringify({
    items: finding.evidence.slice(0, EVIDENCE_ITEM_LIMIT),
    total: finding.evidence.length,
  });

export interface FindingSync {
  opened: number;
  resolved: number;
}

/**
 * Brings the open findings of one subject in line with a fresh evaluation:
 * new causes are opened, causes that no longer apply are resolved, and the
 * severity and waiver state of the rest are refreshed.
 */
export const syncFindings = async (
  subjectKey: string,
  findings: readonly Finding[],
  safetyClass: SafetyClass,
  now: number,
): Promise<FindingSync> => {
  const openRows = await query<FindingRow>(
    `SELECT id, rule_id, subject_key, cause_key, severity, waiver_id, blocking
       FROM findings WHERE subject_key = ? AND resolved_at IS NULL`,
    [subjectKey],
  );
  const open = new Map(openRows.map((row) => [identity(row.rule_id, row.cause_key), row]));
  const current = new Map(findings.map((finding) => [identity(finding.ruleId, finding.causeKey), finding]));

  let opened = 0;
  let resolved = 0;

  for (const [key, row] of open) {
    const finding = current.get(key);
    if (!finding) {
      await execute('UPDATE findings SET resolved_at = ? WHERE id = ?', [now, toNumber(row.id)]);
      resolved += 1;
      continue;
    }
    const waiverId = finding.waiverId === null ? null : Number(finding.waiverId);
    const storedWaiverId = row.waiver_id === null ? null : toNumber(row.waiver_id);
    if (row.severity !== finding.severity || storedWaiverId !== waiverId || (row.blocking === 1) !== finding.blocking) {
      await execute('UPDATE findings SET severity = ?, waiver_id = ?, blocking = ? WHERE id = ?', [
        finding.severity,
        waiverId,
        finding.blocking ? 1 : 0,
        toNumber(row.id),
      ]);
    }
  }

  for (const [key, finding] of current) {
    if (open.has(key)) continue;
    await execute(
      `INSERT INTO findings
         (rule_id, subject_type, subject_key, tc_key, cause_key, severity, safety_class, waiver_id, blocking,
          explanation, evidence, opened_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        finding.ruleId,
        finding.subjectType,
        finding.subjectKey,
        finding.testCaseKey,
        finding.causeKey,
        finding.severity,
        safetyClass,
        finding.waiverId === null ? null : Number(finding.waiverId),
        finding.blocking ? 1 : 0,
        finding.explanation,
        serializeEvidence(finding),
        now,
      ],
    );
    opened += 1;
  }

  return { opened, resolved };
};

/** Closes every open finding of a subject, for example when its work item is deleted. */
export const resolveAllFindings = async (subjectKey: string, now: number): Promise<void> => {
  await execute('UPDATE findings SET resolved_at = ? WHERE subject_key = ? AND resolved_at IS NULL', [now, subjectKey]);
};

interface WaiverRow {
  id: string | number;
  rule_id: string;
  subject_key: string;
  cause_key: string;
  rationale: string;
  accepted_by: string;
  accepted_at: string | number;
}

/** Waivers that have not been revoked, for the given work items or change ids. */
export const getActiveWaivers = async (subjectKeys: readonly string[]): Promise<Map<string, Waiver[]>> => {
  const rows = await queryIn<WaiverRow>(
    subjectKeys,
    (inList) =>
      `SELECT id, rule_id, subject_key, cause_key, rationale, accepted_by, accepted_at
         FROM waivers WHERE subject_key IN (${inList}) AND revoked_at IS NULL`,
  );
  const grouped = new Map<string, Waiver[]>();
  for (const row of rows) {
    const waiver: Waiver = {
      id: String(row.id),
      ruleId: row.rule_id as RuleId,
      subjectKey: row.subject_key,
      causeKey: row.cause_key,
      rationale: row.rationale,
      acceptedBy: row.accepted_by,
      acceptedAt: toNumber(row.accepted_at),
    };
    const list = grouped.get(row.subject_key);
    if (list) list.push(waiver);
    else grouped.set(row.subject_key, [waiver]);
  }
  return grouped;
};

export const countOpenFindings = async (): Promise<{ open: number; blocking: number }> => {
  const [row] = await query<{ total: string | number; blocking: string | number | null }>(
    'SELECT COUNT(*) AS total, SUM(blocking) AS blocking FROM findings WHERE resolved_at IS NULL',
  );
  return { open: toNumber(row?.total), blocking: toNumber(row?.blocking) };
};

export interface WaiverInsert {
  ruleId: RuleId;
  subjectKey: string;
  causeKey: string;
  rationale: string;
  acceptedBy: string;
}

export const insertWaivers = async (waivers: readonly WaiverInsert[], now: number): Promise<void> => {
  for (const waiver of waivers) {
    await execute(
      'INSERT INTO waivers (rule_id, subject_key, cause_key, rationale, accepted_by, accepted_at) VALUES (?, ?, ?, ?, ?, ?)',
      [waiver.ruleId, waiver.subjectKey, waiver.causeKey, waiver.rationale, waiver.acceptedBy, now],
    );
  }
};

/** Ends every active waiver of a subject. The rows stay as history. Returns how many were ended. */
export const revokeWaivers = async (subjectKey: string, accountId: string, now: number): Promise<number> => {
  const result = await execute(
    'UPDATE waivers SET revoked_by = ?, revoked_at = ? WHERE subject_key = ? AND revoked_at IS NULL',
    [accountId, now, subjectKey],
  );
  return result.affectedRows ?? 0;
};

export interface OpenChangeFinding {
  changeId: string;
  explanation: string;
  severity: string;
  openedAt: number;
}

/** Open "untraced change" findings, newest first. */
export const getOpenChangeFindings = async (limit: number): Promise<OpenChangeFinding[]> => {
  const rows = await query<{ subject_key: string; explanation: string; severity: string; opened_at: string | number }>(
    `SELECT subject_key, explanation, severity, opened_at FROM findings
      WHERE resolved_at IS NULL AND subject_type = 'change' ORDER BY opened_at DESC ${limitClause(limit)}`,
  );
  return rows.map((row) => ({
    changeId: row.subject_key,
    explanation: row.explanation,
    severity: row.severity,
    openedAt: toNumber(row.opened_at),
  }));
};

export interface ReverifyRequest {
  targetKey: string;
  issueKey: string;
  requestedBy: string;
  requestedAt: number;
}

export const insertReverifyRequest = async (request: ReverifyRequest): Promise<void> => {
  await execute('INSERT INTO reverify_requests (target_key, issue_key, requested_by, requested_at) VALUES (?, ?, ?, ?)', [
    request.targetKey,
    request.issueKey,
    request.requestedBy,
    request.requestedAt,
  ]);
};

/** The most recent re-verification request per work item. */
export const getLatestReverifyRequests = async (targetKeys: readonly string[]): Promise<Map<string, ReverifyRequest>> => {
  const rows = await queryIn<{ target_key: string; issue_key: string; requested_by: string; requested_at: string | number }>(
    targetKeys,
    (inList) =>
      `SELECT target_key, issue_key, requested_by, requested_at FROM reverify_requests
        WHERE target_key IN (${inList}) ORDER BY requested_at`,
  );
  const latest = new Map<string, ReverifyRequest>();
  for (const row of rows) {
    latest.set(row.target_key, {
      targetKey: row.target_key,
      issueKey: row.issue_key,
      requestedBy: row.requested_by,
      requestedAt: toNumber(row.requested_at),
    });
  }
  return latest;
};

/** Re-verification requests of one work item, newest first. */
export const getReverifyRequests = async (targetKey: string, limit: number): Promise<ReverifyRequest[]> => {
  const rows = await query<{ target_key: string; issue_key: string; requested_by: string; requested_at: string | number }>(
    `SELECT target_key, issue_key, requested_by, requested_at FROM reverify_requests
      WHERE target_key = ? ORDER BY requested_at DESC ${limitClause(limit)}`,
    [targetKey],
  );
  return rows.map((row) => ({
    targetKey: row.target_key,
    issueKey: row.issue_key,
    requestedBy: row.requested_by,
    requestedAt: toNumber(row.requested_at),
  }));
};

/** Removes findings and waivers of the commits of one repository (rule R5). */
export const purgeChangeRecords = async (repo: string): Promise<void> => {
  const prefix = `${repo.replace(/[\\%_]/g, '\\$&')}@%`;
  await execute('DELETE FROM findings WHERE subject_key LIKE ?', [prefix]);
  await execute('DELETE FROM waivers WHERE subject_key LIKE ?', [prefix]);
};

/**
 * Removes findings, waivers and re-verification requests of the given work
 * items, and the records of one repository's commits. Used only by the demo
 * reset, for demo work items and the demo repository.
 */
export const purgeDemoRecords = async (issueKeys: readonly string[], repo: string): Promise<void> => {
  for (const part of chunk([...new Set(issueKeys)], 200)) {
    const inList = placeholders(part.length);
    await execute(`DELETE FROM findings WHERE subject_key IN (${inList})`, part);
    await execute(`DELETE FROM waivers WHERE subject_key IN (${inList})`, part);
    await execute(`DELETE FROM reverify_requests WHERE target_key IN (${inList})`, part);
  }
  await purgeChangeRecords(repo);
};

/** Work items with at least one open finding. */
export const getItemsWithOpenFindings = async (): Promise<string[]> => {
  const rows = await query<{ subject_key: string }>(
    "SELECT DISTINCT subject_key FROM findings WHERE resolved_at IS NULL AND subject_type = 'item'",
  );
  return rows.map((row) => row.subject_key);
};
